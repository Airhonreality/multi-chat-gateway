import pino, { type LoggerOptions } from "pino";
import { currentCorrelationId } from "./correlation";
import { redact, redactString } from "./redact";

/**
 * Logger de apps/web (E12 hallazgo D; E13 calidad). Basado en pino. La redacción de `redact.ts` se
 * aplica dos veces: al mensaje y a los campos en la llamada, y en `formatters.log` de pino, que es
 * la última barrera antes de escribir. Todas las líneas llevan `correlation_id` cuando hay una
 * ejecución de `runWithCorrelation` activa (ver correlation.ts).
 *
 * Usar este módulo en lugar de `console` en el código de la aplicación.
 */

export type LogLevel = "info" | "warn" | "error";
export type LogSink = (level: LogLevel, line: string) => void;

export interface Logger {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

/** Registro final: campos redactados, sin valores de entorno ni cabeceras. */
function redactRecord(record: Record<string, unknown>): Record<string, unknown> {
  return redact(record) as Record<string, unknown>;
}

/** Línea JSON con el mensaje y los campos ya redactados (misma forma que emite pino). */
export function formatLogLine(
  level: LogLevel,
  message: string,
  fields: Record<string, unknown> = {},
): string {
  const correlationId = currentCorrelationId();
  return JSON.stringify({
    level,
    time: new Date().toISOString(),
    msg: redactString(message),
    ...(correlationId ? { correlation_id: correlationId } : {}),
    ...redactRecord(fields),
  });
}

const consoleSink: LogSink = (level, line) => {
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.info(line);
};

function pinoOptions(): LoggerOptions {
  return {
    level: "info",
    base: undefined,
    messageKey: "msg",
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: {
      level: (label) => ({ level: label }),
      log: (object) => redactRecord(object),
    },
    mixin() {
      const correlationId = currentCorrelationId();
      return correlationId ? { correlation_id: correlationId } : {};
    },
    // Defensa adicional: rutas conocidas con valores sensibles, aunque el nombre no esté en la lista.
    redact: {
      paths: ["authorization", "*.authorization", "*.password", "*.token", "*.secret", "*.apiKey", "*.ciphertext"],
      censor: "[REDACTADO]",
    },
  };
}

/** Escritor de pino que entrega cada línea al sink (consola por defecto). */
function sinkStream(sink: LogSink) {
  return {
    write(chunk: string) {
      const line = chunk.trimEnd();
      let level: LogLevel = "info";
      try {
        const parsed = JSON.parse(line) as { level?: string };
        if (parsed.level === "warn" || parsed.level === "error") level = parsed.level;
      } catch {
        // Línea no JSON: se trata como info; pino siempre emite JSON.
      }
      sink(level, line);
    },
  };
}

export function createLogger(sink: LogSink = consoleSink): Logger {
  const instance = pino(pinoOptions(), sinkStream(sink));
  return {
    info: (message, fields) => instance.info(redactRecord(fields ?? {}), redactString(message)),
    warn: (message, fields) => instance.warn(redactRecord(fields ?? {}), redactString(message)),
    error: (message, fields) => instance.error(redactRecord(fields ?? {}), redactString(message)),
  };
}

/** Destino actual del logger global. Las pruebas lo cambian con `setLogSink` para capturar líneas. */
const active: { sink: LogSink } = { sink: consoleSink };

export const logger: Logger = createLogger((level, line) => active.sink(level, line));

/** Sustituye el destino del logger global (pruebas). Sin argumento, vuelve a la consola. */
export function setLogSink(sink?: LogSink): void {
  active.sink = sink ?? consoleSink;
}
