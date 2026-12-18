/**
 * Criterio de activación de la captura cruda de la primera conexión (docs/gateway-captura-primera-conexion.md).
 *
 * - Empieza cuando el socket se abre con la sesión sin vincular (no hay `creds.me`): antes de que aparezca el QR.
 * - Sigue grabando durante el vínculo y la sincronización posterior (la que trae el historial).
 * - Se completa cuando la sesión está vinculada y no llega ningún evento durante `quietMs` (silencio). Después se
 *   copia en frío. Por defecto 10 minutos (MCG_CAPTURE_QUIET_MS).
 * - Un reinicio en medio reanuda la misma carpeta en curso; no crea otra. Si la sesión ya estaba vinculada al
 *   arrancar y hay una captura en curso de esa sesión, la retoma y la completa tras el silencio.
 * - Una sesión vinculada sin captura en curso no graba nada.
 *
 * Ningún fallo de esta clase debe tumbar el gateway: todo se registra y se traga aquí.
 */
import { readdir } from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CaptureWriter,
  assertCaptureLocation,
  attachRawCapture,
  captureNameFor,
  copiaFria,
  encodePayload,
  isLinked,
  readCaptureManifest,
  resolveCaptureRoot,
  resolveColdRoot,
  type CaptureLogger,
  type CaptureSink,
  type CaptureSource,
  type CredsLike,
} from "./raw-capture";

export const QUIET_MS_DEFAULT = 600_000;

/** Estados: idle (nada que grabar), opening (abriendo o reanudando), capturing, done (completa), closed (apagado). */
export type SessionState = "idle" | "opening" | "capturing" | "done" | "closed";

export interface RawCaptureSessionOptions {
  sessionId: string;
  env: Record<string, string | undefined>;
  logger: CaptureLogger;
  /** Silencio tras el vínculo que da la captura por completa. */
  quietMs?: number;
  now?: () => Date;
  /** Repositorio git que no puede contener la captura sin que la ignore .gitignore. */
  repoRoot?: string;
}

interface PendingRecord {
  event: string;
  ts: string;
  json: string;
  error: string | undefined;
}

/** Raíz del repo: apps/gateway-baileys/src/ -> ../../.. */
const REPO_ROOT_DEFAULT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));

function quietMsFrom(env: Record<string, string | undefined>): number {
  const raw = Number(env.MCG_CAPTURE_QUIET_MS);
  return Number.isInteger(raw) && raw >= 1_000 ? raw : QUIET_MS_DEFAULT;
}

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

export class RawCaptureSession {
  private readonly sessionId: string;
  private readonly logger: CaptureLogger;
  private readonly rootDir: string;
  private readonly coldRoot: string;
  private readonly quietMs: number;
  private readonly now: () => Date;
  private readonly repoRoot: string | undefined;
  private readonly attached = new WeakSet<object>();
  private readonly pending: PendingRecord[] = [];
  private readonly sink: CaptureSink = { record: (event, payload) => this.recordEvent(event, payload) };
  private stateValue: SessionState = "idle";
  private writer: CaptureWriter | null = null;
  private opening: Promise<void> | null = null;
  private linked = false;
  private quietTimer: ReturnType<typeof setTimeout> | null = null;
  private resolveFinished: () => void = () => undefined;

  /** Se resuelve cuando la captura queda completa y, si procede, copiada en frío. */
  readonly finished: Promise<void> = new Promise<void>((resolve) => {
    this.resolveFinished = resolve;
  });

  constructor(options: RawCaptureSessionOptions) {
    this.sessionId = options.sessionId;
    this.logger = options.logger;
    this.rootDir = resolveCaptureRoot(options.env);
    this.coldRoot = resolveColdRoot(options.env);
    this.quietMs = options.quietMs ?? quietMsFrom(options.env);
    this.now = options.now ?? (() => new Date());
    this.repoRoot = options.repoRoot ?? REPO_ROOT_DEFAULT;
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
      if (this.stateValue === "idle") {
        const vinculada = isLinked(creds);
        if (vinculada) this.linked = true;
        this.openCapture(vinculada);
      }
      if (this.attached.has(source)) return;
      this.attached.add(source);
      attachRawCapture(source, this.sink, this.logger);
    } catch (error) {
      this.logger.error({ error: String(error) }, "raw_capture.socket_failed");
    }
  }

  /** Apagado ordenado: espera a la apertura en curso y deja la captura en curso (se reanuda al volver). */
  async close(): Promise<void> {
    try {
      if (this.opening !== null) await this.opening;
      this.stateValue = "closed";
      this.clearQuietTimer();
      if (this.writer !== null) {
        const writer = this.writer;
        this.writer = null;
        await writer.close();
      }
    } catch (error) {
      this.logger.error({ error: String(error) }, "raw_capture.close_failed");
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
        if (this.linked) this.armQuietTimer();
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
      enCurso ??
      path.join(this.rootDir, captureNameFor(this.now(), new Set(await listDirs(this.rootDir))));
    assertCaptureLocation(dir, this.repoRoot);
    return CaptureWriter.open({ dir, sessionId: this.sessionId, name: path.basename(dir), logger: this.logger, now: this.now });
  }

  private recordEvent(event: string, payload: unknown): void {
    if (this.stateValue === "idle" || this.stateValue === "done" || this.stateValue === "closed") return;
    if (event === "creds.update" && isLinked(payload as CredsLike | null)) this.linked = true;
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
    if (this.linked && this.stateValue === "capturing") this.armQuietTimer();
  }

  private armQuietTimer(): void {
    this.clearQuietTimer();
    this.quietTimer = setTimeout(() => {
      this.quietTimer = null;
      void this.complete();
    }, this.quietMs);
    this.quietTimer.unref?.();
  }

  private clearQuietTimer(): void {
    if (this.quietTimer !== null) clearTimeout(this.quietTimer);
    this.quietTimer = null;
  }

  private async complete(): Promise<void> {
    if (this.stateValue !== "capturing" || this.writer === null) return;
    this.stateValue = "done";
    const writer = this.writer;
    this.writer = null;
    try {
      const manifiesto = await writer.complete();
      this.logger.info({ dir: writer.dir, totalRecords: manifiesto.totalRecords }, "raw_capture.completed");
      const copia = await copiaFria({ source: writer.dir, coldRoot: this.coldRoot, name: path.basename(writer.dir) });
      this.logger.info({ target: copia.target, sha256: copia.sha256 }, "raw_capture.cold_copy_ok");
    } catch (error) {
      this.logger.error({ error: String(error) }, "raw_capture.complete_failed");
    } finally {
      this.resolveFinished();
    }
  }
}
