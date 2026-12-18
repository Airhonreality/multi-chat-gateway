/**
 * Captura cruda de la primera conexión de WhatsApp (ver docs/gateway-captura-primera-conexion.md).
 *
 * Graba cada evento que emite el socket de Baileys, sin consolidar, en un JSON Lines con número de secuencia,
 * marca de tiempo, nombre del evento y carga. Es la única fuente del historial de un vínculo nuevo: una sesión ya
 * vinculada no lo reenvía, así que la captura y su copia fría no se borran nunca desde aquí.
 *
 * Contenido sensible: la captura incluye `creds.update` (claves privadas de la sesión) y el contenido de los
 * mensajes. Por eso el directorio es solo del propietario (0700) y el fichero se crea con 0600.
 */
import { spawnSync } from "node:child_process";
import { createHash, type Hash } from "node:crypto";
import { constants as fsConstants, createReadStream, promises as fs } from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import { createInterface } from "node:readline";
import { BufferJSON } from "@whiskeysockets/baileys";

export const CAPTURE_FILE_NAME = "eventos.jsonl";
export const MANIFEST_FILE_NAME = "manifest.json";
export const CAPTURE_NAME_SUFFIX = "primera-conexion";
export const CAPTURE_FORMAT_VERSION = 1;
const MANIFEST_DEBOUNCE_MS = 2_000;
/** Petición de cierre que escribe `gateway-control.sh capture-close` en la raíz de capturas. */
export const CLOSE_REQUEST_FILE = "cierre.solicitud.json";
/** Resultado de esa petición, escrito por el gateway. */
export const CLOSE_RESULT_FILE = "cierre.resultado.json";
/** Operador válido: mismo patrón que valida gateway-control.sh. */
export const OPERADOR_PATRON = /^[A-Za-z0-9._@-]{1,64}$/;
/** Sufijo de la carpeta fría de checkpoints (`<nombre>.checkpoints/`), distinta de la copia final. */
export const CHECKPOINT_DIR_SUFFIX = ".checkpoints";

/** Lo mínimo que usa el módulo de un logger (pino lo cumple). */
export interface CaptureLogger {
  info(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
  error(obj: object, msg?: string): void;
}

export type RawCaptureErrorCode =
  | "destino_existe"
  | "origen_no_completo"
  | "ya_completa"
  | "sesion_distinta"
  | "captura_corrupta"
  | "sha_no_coincide"
  | "ubicacion_no_ignorada";

/** Error explícito del módulo: el código permite distinguir el motivo sin depender del texto. */
export class RawCaptureError extends Error {
  readonly code: RawCaptureErrorCode;

  constructor(code: RawCaptureErrorCode, message: string) {
    super(message);
    this.name = "RawCaptureError";
    this.code = code;
  }
}

export interface CaptureManifest {
  format: number;
  sessionId: string;
  name: string;
  status: "in_progress" | "complete";
  startedAt: string;
  endedAt: string | null;
  /** Operador que cerró la captura con capture-close. Null si no se ha cerrado por petición. */
  closedBy: string | null;
  updatedAt: string;
  file: string;
  totalRecords: number;
  lastSeq: number;
  countsByEvent: Record<string, number>;
  /** Bytes del fichero de eventos hasta el último registro escrito. */
  bytes: number;
  /** sha256 del fichero de eventos tal como está en disco en el momento del manifiesto. */
  sha256: string;
  /** Registros que no se pudieron escribir (cada hueco de secuencia corresponde a uno de ellos). */
  failedWrites: number;
}

export interface CaptureRecord {
  seq: number;
  ts: string;
  event: string;
  payload: unknown;
  /** Presente si la carga no se pudo serializar (p. ej. referencia circular). El registro se conserva igualmente. */
  payloadError?: string;
}

/* ------------------------------------------------------------------ codificación */

/**
 * Marcadores para los valores que JSON no representa. Los Buffers y Uint8Array usan BufferJSON de Baileys.
 * La clave "$mcg" evita colisiones con los datos de Baileys.
 */
function replacer(key: string, value: unknown): unknown {
  if (typeof value === "bigint") return { $mcg: "bigint", value: value.toString() };
  if (typeof value === "number" && !Number.isFinite(value)) return { $mcg: "numero", value: String(value) };
  if (value instanceof Error) {
    return { $mcg: "error", name: value.name, message: value.message, props: { ...value } };
  }
  return BufferJSON.replacer(key, value);
}

/**
 * Restaura Buffers con BufferJSON de Baileys (solo su rama `type: "Buffer"`, sin su heurística de claves numéricas,
 * que convertiría objetos normales en Buffer) y los marcadores de arriba.
 */
function reviver(key: string, value: unknown): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  const objeto = value as Record<string, unknown>;
  if (objeto.type === "Buffer") return BufferJSON.reviver(key, value);
  if (!("$mcg" in objeto)) return value;
  switch (objeto.$mcg) {
    case "bigint":
      return BigInt(String(objeto.value));
    case "numero":
      return Number(String(objeto.value));
    case "error": {
      const error = new Error(String(objeto.message));
      Object.assign(error, (objeto.props as Record<string, unknown>) ?? {});
      error.name = String(objeto.name);
      return error;
    }
    default:
      return value;
  }
}

/** JSON de una carga, sin pérdida. Lanza si la carga no es serializable (p. ej. circular). */
export function encodePayload(payload: unknown): string {
  const json = JSON.stringify(payload, replacer);
  return json === undefined ? "null" : json;
}

/** Una línea JSON (sin salto final). La carga ya viene serializada para fijar el estado en el momento del evento. */
export function encodeRecordLine(
  seq: number,
  ts: string,
  event: string,
  payloadJson: string,
  payloadError?: string,
): string {
  const error = payloadError === undefined ? "" : `,"payloadError":${JSON.stringify(payloadError)}`;
  return `{"seq":${seq},"ts":${JSON.stringify(ts)},"event":${JSON.stringify(event)},"payload":${payloadJson}${error}}`;
}

export function decodeRecordLine(line: string): CaptureRecord {
  const parsed = JSON.parse(line, reviver) as Partial<CaptureRecord>;
  if (typeof parsed.seq !== "number" || typeof parsed.ts !== "string" || typeof parsed.event !== "string") {
    throw new RawCaptureError("captura_corrupta", "registro sin seq, ts o event");
  }
  const record: CaptureRecord = { seq: parsed.seq, ts: parsed.ts, event: parsed.event, payload: parsed.payload ?? null };
  if (typeof parsed.payloadError === "string") record.payloadError = parsed.payloadError;
  return record;
}

function encodeSafely(payload: unknown): { json: string; error?: string } {
  try {
    return { json: encodePayload(payload) };
  } catch (error) {
    return { json: "null", error: error instanceof Error ? error.message : String(error) };
  }
}

/* ------------------------------------------------------------------ utilidades de fichero */

export async function sha256File(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

export async function readCaptureManifest(dir: string): Promise<CaptureManifest | null> {
  let texto: string;
  try {
    texto = await fs.readFile(path.join(dir, MANIFEST_FILE_NAME), "utf8");
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return null;
    throw error;
  }
  try {
    return JSON.parse(texto) as CaptureManifest;
  } catch {
    throw new RawCaptureError("captura_corrupta", `manifiesto ilegible en ${dir}`);
  }
}

/* ------------------------------------------------------------------ rutas y nombres */

/** Carpeta raíz de las capturas. Por defecto fuera del repo y fuera de /tmp. */
export function resolveCaptureRoot(env: Record<string, string | undefined>, home: string = homedir()): string {
  const configurada = env.MCG_CAPTURE_DIR?.trim() ?? "";
  return configurada.length > 0 ? configurada : path.join(home, ".local", "share", "multi_chat_gateway", "captures");
}

/** Raíz de la copia fría. Por defecto ~/.cache/mcg-backups/captures. */
export function resolveColdRoot(env: Record<string, string | undefined>, home: string = homedir()): string {
  const configurada = env.MCG_CAPTURE_COLD_DIR?.trim() ?? "";
  return configurada.length > 0 ? configurada : path.join(home, ".cache", "mcg-backups", "captures");
}

/** `<fecha>-primera-conexion`, con sufijo `-2`, `-3`… si ese nombre ya existe. Nunca reutiliza una carpeta. */
export function captureNameFor(date: Date, existing: ReadonlySet<string>): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const base = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${CAPTURE_NAME_SUFFIX}`;
  if (!existing.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidato = `${base}-${n}`;
    if (!existing.has(candidato)) return candidato;
  }
}

/**
 * Si la captura cae dentro de un repositorio git, exige que git la ignore (`git check-ignore`). Fuera del repo no
 * hace nada. Falla cerrado: si git no responde, no se graba.
 */
export function assertCaptureLocation(dir: string, repoRoot: string | undefined): void {
  if (repoRoot === undefined) return;
  const relativa = path.relative(repoRoot, dir);
  if (relativa === "" || relativa.startsWith("..") || path.isAbsolute(relativa)) return;
  const resultado = spawnSync("git", ["-C", repoRoot, "check-ignore", "-q", "--", path.join(dir, CAPTURE_FILE_NAME)], {
    encoding: "utf8",
  });
  if (resultado.status === 0) return;
  throw new RawCaptureError(
    "ubicacion_no_ignorada",
    `La captura (${dir}) cae dentro del repo y git no la ignora. Añade su carpeta a .gitignore o usa MCG_CAPTURE_DIR fuera del repo.`,
  );
}

/* ------------------------------------------------------------------ escritor */

/** Foto del prefijo escrito: lo que un checkpoint necesita para copiarlo y verificarlo. */
export interface PrefijoCaptura {
  bytes: number;
  lastSeq: number;
  sha256: string;
}

export interface CaptureWriterOptions {
  dir: string;
  sessionId: string;
  name: string;
  logger: CaptureLogger;
  now?: () => Date;
  /** Sustituye la escritura en disco (solo para pruebas de fallo). */
  appendLine?: (line: string) => Promise<void>;
}

interface ScanResult {
  bytes: number;
  counts: Record<string, number>;
  totalRecords: number;
  lastSeq: number;
  hash: Hash;
  truncated: number;
}

/**
 * Lee lo que ya hay en el fichero: recorta una línea final incompleta (corte a mitad de escritura), recalcula
 * conteos, última secuencia y sha256 del prefijo válido. Una línea completa que no parsea es corrupción: no se
 * continúa encima.
 */
async function scanExisting(file: string, logger: CaptureLogger): Promise<ScanResult> {
  const vacio: ScanResult = { bytes: 0, counts: {}, totalRecords: 0, lastSeq: 0, hash: createHash("sha256"), truncated: 0 };
  let tamano: number;
  try {
    tamano = (await fs.stat(file)).size;
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return vacio;
    throw error;
  }

  let ultimoSalto = -1;
  let offset = 0;
  for await (const chunk of createReadStream(file)) {
    const buffer = chunk as Buffer;
    const indice = buffer.lastIndexOf(0x0a);
    if (indice !== -1) ultimoSalto = offset + indice;
    offset += buffer.length;
  }
  const bytes = ultimoSalto + 1;
  const truncated = tamano - bytes;
  if (truncated > 0) logger.warn({ file, bytesDescartados: truncated }, "raw_capture.tail_truncated");

  const hash = createHash("sha256");
  const counts: Record<string, number> = {};
  let totalRecords = 0;
  let lastSeq = 0;
  if (bytes > 0) {
    for await (const chunk of createReadStream(file, { start: 0, end: bytes - 1 })) hash.update(chunk as Buffer);
    const lector = createInterface({
      input: createReadStream(file, { start: 0, end: bytes - 1 }),
      crlfDelay: Number.POSITIVE_INFINITY,
    });
    let numero = 0;
    for await (const linea of lector) {
      numero += 1;
      let registro: CaptureRecord;
      try {
        registro = decodeRecordLine(linea);
      } catch {
        throw new RawCaptureError("captura_corrupta", `la línea ${numero} de ${file} no es un registro válido`);
      }
      if (registro.seq <= lastSeq) {
        throw new RawCaptureError("captura_corrupta", `secuencia no creciente en la línea ${numero} de ${file}`);
      }
      lastSeq = registro.seq;
      totalRecords += 1;
      counts[registro.event] = (counts[registro.event] ?? 0) + 1;
    }
  }
  if (truncated > 0) await fs.truncate(file, bytes);
  return { bytes, counts, totalRecords, lastSeq, hash, truncated };
}

/**
 * Escribe la captura en una carpeta. Crea o reanuda (modo append) según exista ya un fichero de la misma sesión.
 * Los registros se escriben en orden de emisión; un fallo de escritura se registra y se cuenta, nunca se lanza al
 * emisor.
 */
export class CaptureWriter {
  private readonly now: () => Date;
  private readonly logger: CaptureLogger;
  private readonly sessionId: string;
  private readonly name: string;
  private readonly dirPath: string;
  private readonly appendOverride: ((line: string) => Promise<void>) | undefined;
  private handle: Awaited<ReturnType<typeof fs.open>> | null = null;
  private tail: Promise<void> = Promise.resolve();
  private manifestTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private status: CaptureManifest["status"] = "in_progress";
  private startedAt: string;
  private endedAt: string | null = null;
  private closedBy: string | null;
  private lastSeq: number;
  private totalRecords: number;
  private bytes: number;
  private failedWrites: number;
  private counts: Record<string, number>;
  private hash: Hash;

  private constructor(options: CaptureWriterOptions, scanned: ScanResult, previo: CaptureManifest | null) {
    this.now = options.now ?? (() => new Date());
    this.logger = options.logger;
    this.sessionId = options.sessionId;
    this.name = options.name;
    this.dirPath = options.dir;
    this.appendOverride = options.appendLine;
    this.startedAt = previo?.startedAt ?? this.now().toISOString();
    this.closedBy = previo?.closedBy ?? null;
    this.lastSeq = scanned.lastSeq;
    this.totalRecords = scanned.totalRecords;
    this.bytes = scanned.bytes;
    this.failedWrites = previo?.failedWrites ?? 0;
    this.counts = scanned.counts;
    this.hash = scanned.hash;
  }

  static async open(options: CaptureWriterOptions): Promise<CaptureWriter> {
    await fs.mkdir(options.dir, { recursive: true, mode: 0o700 });
    const previo = await readCaptureManifest(options.dir);
    if (previo !== null) {
      if (previo.sessionId !== options.sessionId) {
        throw new RawCaptureError("sesion_distinta", `${options.dir} pertenece a la sesión ${previo.sessionId}`);
      }
      if (previo.status === "complete") throw new RawCaptureError("ya_completa", `${options.dir} ya está completa`);
    }
    const file = path.join(options.dir, CAPTURE_FILE_NAME);
    const scanned = await scanExisting(file, options.logger);
    const writer = new CaptureWriter(options, scanned, previo);
    if (options.appendLine === undefined) {
      writer.handle = await fs.open(file, "a", 0o600);
    }
    await writer.persistManifest();
    options.logger.info(
      { dir: options.dir, sessionId: options.sessionId, lastSeq: scanned.lastSeq, totalRecords: scanned.totalRecords },
      scanned.totalRecords > 0 ? "raw_capture.resumed" : "raw_capture.started",
    );
    return writer;
  }

  get dir(): string {
    return this.dirPath;
  }

  /** Registro con la carga serializada en este momento (sin esperar a la escritura). */
  record(event: string, payload: unknown): void {
    const { json, error } = encodeSafely(payload);
    if (error !== undefined) this.logger.error({ event, error, dir: this.dirPath }, "raw_capture.payload_unserializable");
    this.recordEncoded(event, this.now().toISOString(), json, error);
  }

  recordEncoded(event: string, ts: string, payloadJson: string, payloadError?: string): void {
    if (this.closed) {
      this.failedWrites += 1;
      this.logger.error({ event, dir: this.dirPath }, "raw_capture.record_after_close");
      return;
    }
    this.tail = this.tail.then(() => this.writeRecord(event, ts, payloadJson, payloadError));
  }

  /** Espera a que se escriban todos los registros encolados. Nunca rechaza. */
  async flush(): Promise<void> {
    await this.drain();
  }

  /**
   * Foto consistente para un checkpoint: espera a los registros encolados, guarda bytes, última secuencia y sha256
   * del prefijo escrito, y lo fuerza a disco. Nunca lanza.
   */
  async prefijo(): Promise<PrefijoCaptura> {
    await this.drain();
    const foto: PrefijoCaptura = { bytes: this.bytes, lastSeq: this.lastSeq, sha256: this.hash.copy().digest("hex") };
    if (this.handle !== null) await this.handle.sync().catch(() => undefined);
    return foto;
  }

  /**
   * Marca la captura como completa, fija el manifiesto final y cierra el fichero. `closedBy` identifica al operador
   * que pidió el cierre. Devuelve el manifiesto escrito.
   */
  async complete(closedBy?: string): Promise<CaptureManifest> {
    if (this.status === "complete") return this.snapshot();
    await this.drain();
    this.closed = true;
    this.clearManifestTimer();
    this.status = "complete";
    this.endedAt = this.now().toISOString();
    this.closedBy = closedBy ?? null;
    const manifiesto = await this.persistManifest();
    await this.releaseHandle();
    this.logger.info({ dir: this.dirPath, totalRecords: manifiesto.totalRecords, sha256: manifiesto.sha256 }, "raw_capture.sealed");
    return manifiesto;
  }

  /** Cierre sin completar (apagado del proceso): la captura queda en curso y se reanuda al volver. */
  async close(): Promise<void> {
    if (this.closed) return;
    await this.drain();
    this.closed = true;
    this.clearManifestTimer();
    await this.persistManifest();
    await this.releaseHandle();
  }

  snapshot(): CaptureManifest {
    return {
      format: CAPTURE_FORMAT_VERSION,
      sessionId: this.sessionId,
      name: this.name,
      status: this.status,
      startedAt: this.startedAt,
      endedAt: this.endedAt,
      closedBy: this.closedBy,
      updatedAt: this.now().toISOString(),
      file: CAPTURE_FILE_NAME,
      totalRecords: this.totalRecords,
      lastSeq: this.lastSeq,
      countsByEvent: { ...this.counts },
      bytes: this.bytes,
      sha256: this.hash.copy().digest("hex"),
      failedWrites: this.failedWrites,
    };
  }

  private async drain(): Promise<void> {
    let anterior: Promise<void>;
    do {
      anterior = this.tail;
      await anterior;
    } while (anterior !== this.tail);
  }

  private async writeRecord(event: string, ts: string, payloadJson: string, payloadError?: string): Promise<void> {
    const seq = this.lastSeq + 1;
    const linea = `${encodeRecordLine(seq, ts, event, payloadJson, payloadError)}\n`;
    try {
      await this.append(linea);
      this.lastSeq = seq;
      this.bytes += Buffer.byteLength(linea);
      this.hash.update(linea);
      this.totalRecords += 1;
      this.counts[event] = (this.counts[event] ?? 0) + 1;
    } catch (error) {
      // La secuencia avanza igualmente: el hueco queda visible en el fichero y en failedWrites.
      this.lastSeq = seq;
      this.failedWrites += 1;
      await this.handle?.truncate(this.bytes).catch(() => undefined);
      this.logger.error({ error: String(error), event, seq, dir: this.dirPath }, "raw_capture.write_failed");
    }
    this.scheduleManifest();
  }

  private async append(linea: string): Promise<void> {
    if (this.appendOverride !== undefined) {
      await this.appendOverride(linea);
      return;
    }
    if (this.handle === null) throw new Error("fichero_de_captura_cerrado");
    await this.handle.appendFile(linea, "utf8");
  }

  private scheduleManifest(): void {
    if (this.manifestTimer !== null || this.closed) return;
    this.manifestTimer = setTimeout(() => {
      this.manifestTimer = null;
      this.tail = this.tail
        .then(() => this.persistManifest())
        .then(
          () => undefined,
          (error: unknown) => this.logger.error({ error: String(error), dir: this.dirPath }, "raw_capture.manifest_failed"),
        );
    }, MANIFEST_DEBOUNCE_MS);
    this.manifestTimer.unref?.();
  }

  private clearManifestTimer(): void {
    if (this.manifestTimer !== null) clearTimeout(this.manifestTimer);
    this.manifestTimer = null;
  }

  /** Escribe el manifiesto (tras fsync del fichero, para que su sha256 describa lo que hay en disco). */
  private async persistManifest(): Promise<CaptureManifest> {
    if (this.handle !== null) await this.handle.sync();
    const manifiesto = this.snapshot();
    const destino = path.join(this.dirPath, MANIFEST_FILE_NAME);
    const temporal = `${destino}.tmp`;
    await fs.writeFile(temporal, `${JSON.stringify(manifiesto, null, 2)}\n`, { mode: 0o600 });
    await fs.rename(temporal, destino);
    return manifiesto;
  }

  private async releaseHandle(): Promise<void> {
    if (this.handle === null) return;
    const handle = this.handle;
    this.handle = null;
    await handle.close();
  }
}

/* ------------------------------------------------------------------ adjunto genérico */

/** Cualquier emisor de eventos (el `ev` de Baileys o un EventEmitter). */
export interface CaptureSource {
  emit(event: string | symbol, ...args: unknown[]): boolean;
}

export interface CaptureSink {
  record(event: string, payload: unknown): void;
}

/**
 * Suscripción genérica: envuelve `emit` para ver TODOS los nombres de evento, también los que no estén en el mapa de
 * tipos de Baileys, y antes de que el buffer de Baileys consolide o descarte duplicados. El oyente original sigue
 * recibiendo el evento con la misma semántica. Devuelve la función que deshace el cambio.
 */
export function attachRawCapture(source: CaptureSource, sink: CaptureSink, logger: CaptureLogger): () => void {
  const original = source.emit;
  const capturing = function (this: unknown, event: string | symbol, ...args: unknown[]): boolean {
    if (typeof event === "string") {
      try {
        sink.record(event, args.length <= 1 ? args[0] : args);
      } catch (error) {
        logger.error({ error: String(error), event }, "raw_capture.record_failed");
      }
    }
    return Reflect.apply(original, this, [event, ...args]) as boolean;
  };
  source.emit = capturing;
  return () => {
    if (source.emit === capturing) source.emit = original;
  };
}

/** Criterio de vínculo: Baileys considera vinculada la sesión con `creds.me` (así decide entre QR y login). */
export interface CredsLike {
  me?: unknown;
  registered?: boolean;
}

export function isLinked(creds: CredsLike | null | undefined): boolean {
  if (creds === null || creds === undefined) return false;
  if (creds.registered === true) return true;
  return Boolean(creds.me);
}

/* ------------------------------------------------------------------ checkpoints */

/** Segmento [fromBytes, toBytes) del fichero de eventos, con el sha256 del prefijo que lleva el escritor. */
export interface CheckpointInput {
  source: string;
  coldDir: string;
  fromBytes: number;
  toBytes: number;
  fromSeq: number;
  toSeq: number;
  /** sha256 del prefijo [0, toBytes) según el escritor. Se comprueba contra el disco antes de escribir nada. */
  prefixSha256: string;
  captureName?: string;
}

export interface CheckpointMeta {
  index: number;
  file: string;
  captureName: string | null;
  fromBytes: number;
  toBytes: number;
  fromSeq: number;
  toSeq: number;
  records: number;
  segmentSha256: string;
  prefixSha256: string;
  createdAt: string;
}

const CHECKPOINT_JSON = /^(\d{4})\.json$/;
const CHECKPOINT_JSONL = /^(\d{4})\.jsonl$/;

function nombreIndice(index: number): string {
  return String(index).padStart(4, "0");
}

async function indiceMaximo(coldDir: string): Promise<number> {
  let nombres: string[];
  try {
    nombres = await fs.readdir(coldDir);
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return 0;
    throw error;
  }
  let maximo = 0;
  for (const nombre of nombres) {
    const coincide = CHECKPOINT_JSON.exec(nombre) ?? CHECKPOINT_JSONL.exec(nombre);
    if (coincide !== null) maximo = Math.max(maximo, Number(coincide[1]));
  }
  return maximo;
}

/** Bytes [desde, hasta) de un fichero. Falla si el fichero no llega a `hasta`. */
async function leerRango(file: string, desde: number, hasta: number): Promise<Buffer> {
  const tamano = hasta - desde;
  const handle = await fs.open(file, "r");
  try {
    const buffer = Buffer.alloc(tamano);
    const { bytesRead } = await handle.read(buffer, 0, tamano, desde);
    if (bytesRead !== tamano) {
      throw new RawCaptureError("captura_corrupta", `${file} no tiene los bytes ${desde}-${hasta} del checkpoint`);
    }
    return buffer;
  } finally {
    await handle.close();
  }
}

/** sha256 del prefijo [0, hasta) leído del disco, en streaming. */
async function sha256Prefijo(file: string, hasta: number): Promise<string> {
  const hash = createHash("sha256");
  if (hasta === 0) return hash.digest("hex");
  for await (const chunk of createReadStream(file, { start: 0, end: hasta - 1 })) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/**
 * Escribe un checkpoint incremental en la carpeta fría: el segmento [fromBytes, toBytes) como `NNNN.jsonl` y sus
 * metadatos como `NNNN.json`. El `.json` se escribe el último, así que su presencia marca un checkpoint completo.
 * Antes de escribir comprueba el prefijo contra el disco. Nunca sobrescribe: el índice siguiente sale del contenido
 * de la carpeta. Todos los ficheros quedan en 0444.
 */
export async function escribirCheckpoint(input: CheckpointInput): Promise<CheckpointMeta> {
  if (input.toBytes < input.fromBytes || input.toSeq < input.fromSeq) {
    throw new RawCaptureError("captura_corrupta", "rango de checkpoint invertido");
  }
  const segmento = await leerRango(input.source, input.fromBytes, input.toBytes);
  const prefixSha256 = await sha256Prefijo(input.source, input.toBytes);
  if (prefixSha256 !== input.prefixSha256) {
    throw new RawCaptureError("sha_no_coincide", `El prefijo de ${input.source} no coincide con lo escrito`);
  }
  await fs.mkdir(input.coldDir, { recursive: true, mode: 0o700 });
  const base = nombreIndice((await indiceMaximo(input.coldDir)) + 1);
  const rutaSegmento = path.join(input.coldDir, `${base}.jsonl`);
  const rutaMeta = path.join(input.coldDir, `${base}.json`);
  const segmentSha256 = createHash("sha256").update(segmento).digest("hex");
  const meta: CheckpointMeta = {
    index: Number(base),
    file: `${base}.jsonl`,
    captureName: input.captureName ?? null,
    fromBytes: input.fromBytes,
    toBytes: input.toBytes,
    fromSeq: input.fromSeq,
    toSeq: input.toSeq,
    records: input.toSeq - input.fromSeq,
    segmentSha256,
    prefixSha256,
    createdAt: new Date().toISOString(),
  };
  try {
    await fs.writeFile(rutaSegmento, segmento, { flag: "wx", mode: 0o444 });
  } catch (error) {
    if ((error as { code?: string }).code === "EEXIST") {
      throw new RawCaptureError("destino_existe", `Ya existe el checkpoint ${rutaSegmento}. No se modifica.`);
    }
    throw error;
  }
  try {
    const releido = await sha256File(rutaSegmento);
    if (releido !== segmentSha256) {
      throw new RawCaptureError("sha_no_coincide", `El segmento ${rutaSegmento} no se escribió igual que en memoria`);
    }
    await fs.writeFile(rutaMeta, `${JSON.stringify(meta, null, 2)}\n`, { flag: "wx", mode: 0o444 });
  } catch (error) {
    await fs.rm(rutaSegmento, { force: true }).catch(() => undefined);
    throw error;
  }
  return meta;
}

/** Metadatos del último checkpoint (índice más alto con `NNNN.json`), o null si no hay ninguno. */
export async function ultimoCheckpoint(coldDir: string): Promise<CheckpointMeta | null> {
  let nombres: string[];
  try {
    nombres = await fs.readdir(coldDir);
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return null;
    throw error;
  }
  const indices = nombres
    .map((nombre) => CHECKPOINT_JSON.exec(nombre))
    .filter((coincide): coincide is RegExpExecArray => coincide !== null)
    .map((coincide) => Number(coincide[1]));
  if (indices.length === 0) return null;
  const texto = await fs.readFile(path.join(coldDir, `${nombreIndice(Math.max(...indices))}.json`), "utf8");
  try {
    return JSON.parse(texto) as CheckpointMeta;
  } catch {
    throw new RawCaptureError("captura_corrupta", `checkpoint ilegible en ${coldDir}`);
  }
}

/* ------------------------------------------------------------------ copia fría */

export interface CopiaFria {
  target: string;
  sha256: string;
  files: string[];
}

/**
 * Copia una captura completa a la carpeta fría. Nunca sobrescribe: si el destino existe, falla sin tocarlo. Verifica
 * sha256 de cada fichero contra el original y contra el manifiesto, y deja los ficheros en 0444 y la carpeta en 0555.
 * Si la verificación falla, borra solo la copia que acaba de crear.
 */
export async function copiaFria(input: { source: string; coldRoot: string; name: string }): Promise<CopiaFria> {
  const manifiesto = await readCaptureManifest(input.source);
  if (manifiesto === null || manifiesto.status !== "complete") {
    throw new RawCaptureError("origen_no_completo", `${input.source} no está completa: no se copia en frío`);
  }
  const target = path.join(input.coldRoot, input.name);
  await fs.mkdir(input.coldRoot, { recursive: true, mode: 0o700 });
  try {
    await fs.mkdir(target, { mode: 0o700 });
  } catch (error) {
    if ((error as { code?: string }).code === "EEXIST") {
      throw new RawCaptureError("destino_existe", `Ya existe la copia fría ${target}. No se modifica.`);
    }
    throw error;
  }
  const ficheros = [CAPTURE_FILE_NAME, MANIFEST_FILE_NAME];
  try {
    for (const fichero of ficheros) {
      await fs.copyFile(path.join(input.source, fichero), path.join(target, fichero), fsConstants.COPYFILE_EXCL);
    }
    const shaOriginal = await sha256File(path.join(input.source, CAPTURE_FILE_NAME));
    const shaCopia = await sha256File(path.join(target, CAPTURE_FILE_NAME));
    const shaManifiestoCopia = await sha256File(path.join(target, MANIFEST_FILE_NAME));
    const shaManifiesto = await sha256File(path.join(input.source, MANIFEST_FILE_NAME));
    if (shaOriginal !== shaCopia || shaCopia !== manifiesto.sha256 || shaManifiestoCopia !== shaManifiesto) {
      throw new RawCaptureError("sha_no_coincide", `La copia de ${input.name} no coincide con el original`);
    }
    for (const fichero of ficheros) await fs.chmod(path.join(target, fichero), 0o444);
    await fs.chmod(target, 0o555);
    return { target, sha256: shaCopia, files: ficheros };
  } catch (error) {
    await fs.rm(target, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}
