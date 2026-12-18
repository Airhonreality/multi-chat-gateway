/**
 * Criterio de activación, checkpoints y cierre de la captura cruda de la primera conexión
 * (docs/gateway-captura-primera-conexion.md).
 *
 * - Empieza cuando el socket se abre con la sesión sin vincular (no hay `creds.me`): antes de que aparezca el QR.
 * - Sigue grabando durante el vínculo y la sincronización posterior (la que trae el historial).
 * - Nunca se completa sola mientras el proceso vive. Se completa solo por cierre explícito: `capturaClose`, que el
 *   operador pide con `gateway-control.sh capture-close` (fichero de petición en la raíz de capturas). El cierre
 *   sella el manifiesto con el operador y copia en frío, verificado.
 * - Checkpoints: cada 5 minutos o cada 500 eventos, lo que ocurra antes. Cada checkpoint copia en frío el tramo
 *   nuevo como `NNNN.jsonl` con su sha256 y su `NNNN.json`. Nunca sobrescribe.
 * - Apagado limpio: copia el tramo pendiente en un checkpoint y deja la captura en curso (no la completa). Al
 *   volver, la sesión vinculada retoma esa captura.
 * - Un reinicio en medio reanuda la misma carpeta en curso; no crea otra.
 * - Una sesión vinculada sin captura en curso no graba nada.
 *
 * Ningún fallo de esta clase debe tumbar el gateway: todo se registra y se traga aquí.
 */
import { readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CAPTURE_FILE_NAME,
  CHECKPOINT_DIR_SUFFIX,
  CLOSE_REQUEST_FILE,
  CLOSE_RESULT_FILE,
  OPERADOR_PATRON,
  CaptureWriter,
  RawCaptureError,
  assertCaptureLocation,
  attachRawCapture,
  captureNameFor,
  copiaFria,
  encodePayload,
  escribirCheckpoint,
  isLinked,
  readCaptureManifest,
  resolveCaptureRoot,
  resolveColdRoot,
  ultimoCheckpoint,
  type CaptureLogger,
  type CaptureSink,
  type CaptureSource,
  type CredsLike,
} from "./raw-capture";

export const CHECKPOINT_MS_DEFAULT = 300_000;
export const CHECKPOINT_EVENTS_DEFAULT = 500;
const POLL_MS_DEFAULT = 1_000;
const ID_PATRON = /^[A-Za-z0-9._-]{1,80}$/;

/** Estados: idle (nada que grabar), opening (abriendo o reanudando), capturing, done (sellada), closed (apagada). */
export type SessionState = "idle" | "opening" | "capturing" | "done" | "closed";

export interface RawCaptureSessionOptions {
  sessionId: string;
  env: Record<string, string | undefined>;
  logger: CaptureLogger;
  now?: () => Date;
  /** Repositorio git que no puede contener la captura sin que la ignore .gitignore. */
  repoRoot?: string;
  /** Checkpoint por tiempo, en ms. Por defecto 5 minutos. */
  checkpointMs?: number;
  /** Checkpoint por número de eventos. Por defecto 500. */
  checkpointEvery?: number;
  /** Cada cuánto se busca una petición de cierre en disco, en ms. Por defecto 1 s. */
  pollMs?: number;
}

export type ResultadoCierre =
  | { estado: "sellada"; dir: string; destino: string; sha256: string; totalRecords: number; operador: string }
  | { estado: "sin_captura" }
  | { estado: "ya_sellada" }
  | { estado: "error"; detalle: string };

interface PendingRecord {
  event: string;
  ts: string;
  json: string;
  error: string | undefined;
}

interface Cursor {
  bytes: number;
  seq: number;
}

/** Raíz del repo: apps/gateway-baileys/src/ -> ../../.. */
const REPO_ROOT_DEFAULT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));

async function listDirs(root: string): Promise<string[]> {
  try {
    const entradas = await readdir(root, { withFileTypes: true });
    return entradas.filter((e) => e.isDirectory()).map((e) => e.name);
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return [];
    throw error;
  }
}

/** Carpeta de una captura en curso de esta misma sesión (la más reciente si hubiera varias). */
async function findInProgressCapture(root: string, sessionId: string, logger: CaptureLogger): Promise<string | null> {
  const candidatas: Array<{ dir: string; startedAt: string }> = [];
  for (const name of await listDirs(root)) {
    const dir = path.join(root, name);
    let manifiesto;
    try {
      manifiesto = await readCaptureManifest(dir);
    } catch (error) {
      logger.warn({ dir, error: String(error) }, "raw_capture.manifest_unreadable");
      continue;
    }
    if (manifiesto !== null && manifiesto.status === "in_progress" && manifiesto.sessionId === sessionId) {
      candidatas.push({ dir, startedAt: manifiesto.startedAt });
    }
  }
  if (candidatas.length === 0) return null;
  candidatas.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  if (candidatas.length > 1) {
    logger.warn({ dirs: candidatas.map((c) => c.dir) }, "raw_capture.several_in_progress");
  }
  return candidatas[0]!.dir;
}

/** Petición de cierre válida o null. Nunca lanza. */
function parsePeticion(texto: string): { id: string; operador: string } | null {
  try {
    const dato = JSON.parse(texto) as { id?: unknown; operador?: unknown } | null;
    if (dato === null || typeof dato.id !== "string" || !ID_PATRON.test(dato.id)) return null;
    if (typeof dato.operador !== "string" || !OPERADOR_PATRON.test(dato.operador)) return null;
    return { id: dato.id, operador: dato.operador };
  } catch {
    return null;
  }
}

export class RawCaptureSession {
  private readonly sessionId: string;
  private readonly logger: CaptureLogger;
  private readonly rootDir: string;
  private readonly coldRoot: string;
  private readonly now: () => Date;
  private readonly repoRoot: string | undefined;
  private readonly checkpointMs: number;
  private readonly checkpointEvery: number;
  private readonly attached = new WeakSet<object>();
  private readonly pending: PendingRecord[] = [];
  private readonly sink: CaptureSink = { record: (event, payload) => this.recordEvent(event, payload) };
  private stateValue: SessionState = "idle";
  private writer: CaptureWriter | null = null;
  private opening: Promise<void> | null = null;
  private cursor: Cursor = { bytes: 0, seq: 0 };
  private eventosDesdeCheckpoint = 0;
  private checkpointTimer: ReturnType<typeof setTimeout> | null = null;
  private checkpointChain: Promise<void> = Promise.resolve();
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private peticionEnCurso = false;
  private resolveFinished: () => void = () => undefined;

  /** Se resuelve cuando la captura queda sellada por cierre explícito (con su copia fría, o con el error). */
  readonly finished: Promise<void> = new Promise<void>((resolve) => {
    this.resolveFinished = resolve;
  });

  constructor(options: RawCaptureSessionOptions) {
    this.sessionId = options.sessionId;
    this.logger = options.logger;
    this.rootDir = resolveCaptureRoot(options.env);
    this.coldRoot = resolveColdRoot(options.env);
    this.now = options.now ?? (() => new Date());
    this.repoRoot = options.repoRoot ?? REPO_ROOT_DEFAULT;
    this.checkpointMs = options.checkpointMs ?? CHECKPOINT_MS_DEFAULT;
    this.checkpointEvery = options.checkpointEvery ?? CHECKPOINT_EVENTS_DEFAULT;
    this.pollTimer = setInterval(() => void this.atenderPeticion(), options.pollMs ?? POLL_MS_DEFAULT);
    this.pollTimer.unref?.();
  }

  get state(): SessionState {
    return this.stateValue;
  }

  /** Carpeta de la captura de esta sesión, cuando ya está abierta. */
  get directory(): string | null {
    return this.writer?.dir ?? null;
  }

  /**
   * Llamada al abrir cada socket (también en las reconexiones). `creds` es el estado de credenciales con el que se
   * abre. Nunca lanza.
   */
  onSocket(source: CaptureSource, creds: CredsLike): void {
    try {
      if (this.stateValue === "done" || this.stateValue === "closed") return;
      if (this.stateValue === "idle") this.openCapture(isLinked(creds));
      if (this.attached.has(source)) return;
      this.attached.add(source);
      attachRawCapture(source, this.sink, this.logger);
    } catch (error) {
      this.logger.error({ error: String(error) }, "raw_capture.socket_failed");
    }
  }

  /**
   * Apagado ordenado: copia el tramo pendiente en un checkpoint y cierra el fichero. La captura queda en curso (no se
   * completa): al volver, la sesión la retoma. Nunca lanza.
   */
  async close(): Promise<void> {
    try {
      if (this.opening !== null) await this.opening;
      this.stateValue = "closed";
      this.detenerSondeo();
      this.clearCheckpointTimer();
      await this.checkpointChain;
      const writer = this.writer;
      if (writer !== null) {
        await this.checkpoint("cierre-limpio");
        this.writer = null;
        await writer.close();
      }
    } catch (error) {
      this.logger.error({ error: String(error) }, "raw_capture.close_failed");
    }
  }

  /**
   * Cierre explícito (único camino para completar la captura, aparte de nada). Sella el manifiesto con el operador,
   * copia en frío y verifica. Nunca lanza.
   */
  async capturaClose(operador: string): Promise<ResultadoCierre> {
    if (!OPERADOR_PATRON.test(operador)) return { estado: "error", detalle: "operador no válido" };
    if (this.opening !== null) await this.opening;
    await this.checkpointChain;
    if (this.stateValue === "done") return { estado: "ya_sellada" };
    const writer = this.writer;
    if (this.stateValue !== "capturing" || writer === null) return { estado: "sin_captura" };
    this.stateValue = "done";
    this.clearCheckpointTimer();
    this.writer = null;
    try {
      const manifiesto = await writer.complete(operador);
      const copia = await copiaFria({ source: writer.dir, coldRoot: this.coldRoot, name: path.basename(writer.dir) });
      this.logger.info(
        { dir: writer.dir, operador, totalRecords: manifiesto.totalRecords, sha256: copia.sha256 },
        "raw_capture.sealed_by_operator",
      );
      return {
        estado: "sellada",
        dir: writer.dir,
        destino: copia.target,
        sha256: copia.sha256,
        totalRecords: manifiesto.totalRecords,
        operador,
      };
    } catch (error) {
      this.logger.error({ error: String(error), dir: writer.dir }, "raw_capture.close_failed");
      return { estado: "error", detalle: String(error) };
    } finally {
      this.resolveFinished();
    }
  }

  private openCapture(vinculadaAlAbrir: boolean): void {
    this.stateValue = "opening";
    this.opening = this.resolveWriter(vinculadaAlAbrir).then(
      (writer) => {
        if (writer === null) {
          this.pending.length = 0;
          this.stateValue = "idle";
          return;
        }
        this.writer = writer;
        for (const registro of this.pending.splice(0)) {
          writer.recordEncoded(registro.event, registro.ts, registro.json, registro.error);
        }
        this.stateValue = "capturing";
        this.armCheckpointTimer();
        this.maybeCheckpoint();
      },
      (error: unknown) => {
        this.pending.length = 0;
        this.stateValue = "idle";
        this.logger.error({ error: String(error), root: this.rootDir }, "raw_capture.open_failed");
      },
    );
    void this.opening.finally(() => {
      this.opening = null;
    });
  }

  /** Reanuda la captura en curso de esta sesión, o crea una nueva si la sesión aún no está vinculada. */
  private async resolveWriter(vinculadaAlAbrir: boolean): Promise<CaptureWriter | null> {
    const enCurso = await findInProgressCapture(this.rootDir, this.sessionId, this.logger);
    if (enCurso === null && vinculadaAlAbrir) return null;
    const dir =
      enCurso ?? path.join(this.rootDir, captureNameFor(this.now(), new Set(await listDirs(this.rootDir))));
    assertCaptureLocation(dir, this.repoRoot);
    const writer = await CaptureWriter.open({
      dir,
      sessionId: this.sessionId,
      name: path.basename(dir),
      logger: this.logger,
      now: this.now,
    });
    try {
      this.cursor = await this.cursorInicial(writer);
    } catch (error) {
      await writer.close();
      throw error;
    }
    return writer;
  }

  /** Punto de partida de los checkpoints: el último de la carpeta fría de esta captura (o el inicio). */
  private async cursorInicial(writer: CaptureWriter): Promise<Cursor> {
    const meta = await ultimoCheckpoint(this.checkpointDir(writer.dir));
    if (meta === null) return { bytes: 0, seq: 0 };
    if (meta.captureName !== path.basename(writer.dir)) {
      throw new RawCaptureError("captura_corrupta", `los checkpoints de ${writer.dir} no son de esta captura`);
    }
    const foto = await writer.prefijo();
    if (foto.lastSeq < meta.toSeq) {
      throw new RawCaptureError("captura_corrupta", `${writer.dir} tiene menos registros que su último checkpoint`);
    }
    return { bytes: meta.toBytes, seq: meta.toSeq };
  }

  private recordEvent(event: string, payload: unknown): void {
    if (this.stateValue === "idle" || this.stateValue === "done" || this.stateValue === "closed") return;
    const ts = this.now().toISOString();
    let json: string;
    let error: string | undefined;
    try {
      json = encodePayload(payload);
    } catch (caught) {
      json = "null";
      error = caught instanceof Error ? caught.message : String(caught);
    }
    if (this.writer !== null) {
      this.writer.recordEncoded(event, ts, json, error);
    } else {
      this.pending.push({ event, ts, json, error });
    }
    this.eventosDesdeCheckpoint += 1;
    this.maybeCheckpoint();
  }

  /** Checkpoint por número de eventos. El propio checkpoint rearma el temporizador por tiempo. */
  private maybeCheckpoint(): void {
    if (this.stateValue !== "capturing" || this.writer === null) return;
    if (this.eventosDesdeCheckpoint < this.checkpointEvery) return;
    this.eventosDesdeCheckpoint = 0;
    this.encadenarCheckpoint("eventos");
  }

  private armCheckpointTimer(): void {
    this.clearCheckpointTimer();
    this.checkpointTimer = setTimeout(() => {
      this.checkpointTimer = null;
      this.eventosDesdeCheckpoint = 0;
      this.encadenarCheckpoint("tiempo");
    }, this.checkpointMs);
    this.checkpointTimer.unref?.();
  }

  private clearCheckpointTimer(): void {
    if (this.checkpointTimer !== null) clearTimeout(this.checkpointTimer);
    this.checkpointTimer = null;
  }

  /** Los checkpoints van en serie: cada uno parte del cursor que dejó el anterior. */
  private encadenarCheckpoint(razon: string): void {
    this.checkpointChain = this.checkpointChain.then(() => this.checkpoint(razon));
  }

  /** Copia en frío el tramo nuevo desde el último checkpoint. Nunca lanza. */
  private async checkpoint(razon: string): Promise<void> {
    const writer = this.writer;
    if (writer === null) return;
    try {
      const desde = this.cursor;
      const foto = await writer.prefijo();
      if (foto.lastSeq > desde.seq) {
        const meta = await escribirCheckpoint({
          source: path.join(writer.dir, CAPTURE_FILE_NAME),
          coldDir: this.checkpointDir(writer.dir),
          fromBytes: desde.bytes,
          toBytes: foto.bytes,
          fromSeq: desde.seq,
          toSeq: foto.lastSeq,
          prefixSha256: foto.sha256,
          captureName: path.basename(writer.dir),
        });
        this.cursor = { bytes: meta.toBytes, seq: meta.toSeq };
        this.logger.info(
          { razon, index: meta.index, toSeq: meta.toSeq, records: meta.records, segmentSha256: meta.segmentSha256 },
          "raw_capture.checkpoint",
        );
      }
    } catch (error) {
      this.logger.error({ razon, error: String(error), dir: writer.dir }, "raw_capture.checkpoint_failed");
    } finally {
      if (this.stateValue === "capturing") this.armCheckpointTimer();
    }
  }

  private checkpointDir(dir: string): string {
    return path.join(this.coldRoot, `${path.basename(dir)}${CHECKPOINT_DIR_SUFFIX}`);
  }

  private detenerSondeo(): void {
    if (this.pollTimer !== null) clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  /** Atiende, si existe, la petición de cierre que deja `gateway-control.sh capture-close`. Nunca lanza. */
  private async atenderPeticion(): Promise<void> {
    if (this.peticionEnCurso || this.stateValue === "closed") return;
    this.peticionEnCurso = true;
    try {
      const ruta = path.join(this.rootDir, CLOSE_REQUEST_FILE);
      let texto: string;
      try {
        texto = await readFile(ruta, "utf8");
      } catch (error) {
        if ((error as { code?: string }).code === "ENOENT") return;
        throw error;
      }
      await rm(ruta, { force: true });
      const peticion = parsePeticion(texto);
      if (peticion === null) {
        await this.escribirResultado({ id: null, estado: "error", detalle: "petición no válida" });
        return;
      }
      const resultado = await this.capturaClose(peticion.operador);
      await this.escribirResultado({
        id: peticion.id,
        ...resultado,
        atendidaEn: this.now().toISOString(),
      });
    } catch (error) {
      this.logger.error({ error: String(error) }, "raw_capture.close_request_failed");
    } finally {
      this.peticionEnCurso = false;
    }
  }

  private async escribirResultado(resultado: Record<string, unknown>): Promise<void> {
    const destino = path.join(this.rootDir, CLOSE_RESULT_FILE);
    const temporal = `${destino}.tmp`;
    await writeFile(temporal, `${JSON.stringify(resultado)}\n`, { mode: 0o600 });
    await rename(temporal, destino);
  }
}
