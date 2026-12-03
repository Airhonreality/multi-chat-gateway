import type { MediaBytesReader, MediaBytesWriter } from "./types";

/** Objeto a copiar. El tipo MIME viene de la tabla de medios (el origen no lo guarda). */
export interface CopyItem {
  objectKey: string;
  mimeType: string;
}

export interface CopyOptions {
  /** Copias en paralelo. Por defecto 4. */
  concurrency?: number;
  /** Reintentos tras el primer intento fallido. Por defecto 3. */
  retries?: number;
  /** Espera base entre reintentos (se duplica en cada reintento). Por defecto 500 ms. */
  retryDelayMs?: number;
  /** Callback opcional por cada fallo definitivo (para logs con correlationId). */
  onError?: (item: CopyItem, error: unknown) => void;
}

export interface CopyResult {
  /** Objetos copiados en esta ejecución. */
  copied: number;
  /** Objetos que ya existían en destino (no se tocan). */
  skipped: number;
  /** Objetos que fallaron tras agotar reintentos. */
  failed: number;
  failedKeys: string[];
}

/**
 * Copia medios de un adaptador a otro (migración local -> nube).
 *
 * Idempotente: si la clave ya existe en destino se salta, así que repetir la ejecución
 * solo copia lo que falta. Las claves son por sha256, por lo que el contenido no cambia.
 * Nunca lanza por un objeto concreto: los fallos se cuentan y se devuelven en `failedKeys`.
 */
export async function copyMediaObjects(
  from: MediaBytesReader,
  to: MediaBytesWriter,
  items: readonly CopyItem[],
  options: CopyOptions = {},
): Promise<CopyResult> {
  const concurrency = options.concurrency ?? 4;
  const retries = options.retries ?? 3;
  const retryDelayMs = options.retryDelayMs ?? 500;
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 32) {
    throw new RangeError("concurrency debe ser un entero entre 1 y 32");
  }
  if (!Number.isSafeInteger(retries) || retries < 0) {
    throw new RangeError("retries debe ser un entero >= 0");
  }

  const result: CopyResult = { copied: 0, skipped: 0, failed: 0, failedKeys: [] };
  let next = 0;

  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const item = items[next++];
      if (!item) continue;
      try {
        const outcome = await copyWithRetry(from, to, item, retries, retryDelayMs);
        if (outcome === "copied") result.copied++;
        else result.skipped++;
      } catch (error) {
        result.failed++;
        result.failedKeys.push(item.objectKey);
        options.onError?.(item, error);
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return result;
}

async function copyWithRetry(
  from: MediaBytesReader,
  to: MediaBytesWriter,
  item: CopyItem,
  retries: number,
  retryDelayMs: number,
): Promise<"copied" | "skipped"> {
  let attempt = 0;
  for (;;) {
    try {
      if (await to.exists(item.objectKey)) return "skipped";
      const bytes = await from.getBytes(item.objectKey);
      await to.putBytes(item.objectKey, bytes, { mimeType: item.mimeType });
      return "copied";
    } catch (error) {
      if (attempt >= retries) throw error;
      attempt++;
      await sleep(retryDelayMs * 2 ** (attempt - 1));
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
