import { z } from "zod";
import type {
  ChannelCapabilities,
  ChannelProvider,
  HistoryControlCommand,
  HistoryProgress,
  InboundEventV1,
  OutboundMessageV1,
  RealtimeEventV1,
} from "@agency/contracts";

/** Error de envío sin adaptador real en modo real. No se reintenta: el mensaje queda fallido con esta causa. */
export const CHANNEL_UNAVAILABLE = "CHANNEL_UNAVAILABLE";

export type Result<T, E = Error> =
  | { ok: true; value: T }
  | { ok: false; error: E };

export const ok = <T, E = Error>(value: T): Result<T, E> => ({ ok: true, value });
export const err = <T, E = Error>(error: E): Result<T, E> => ({ ok: false, error });

export interface ChannelSecrets {}
export interface SendContext {
  organizationId: string;
  conversationId: string;
  actor: "human" | "ai";
  expectedVersion?: number | null;
}

export interface ChannelPort {
  readonly id: ChannelProvider;
  readonly capabilities: ChannelCapabilities;
  verifyInbound(
    req: { headers: Record<string, string>; body: string },
    secrets: ChannelSecrets,
  ): { ok: true } | { ok: false; code: string };
  parseInbound(payload: unknown): {
    ok: true;
    events: InboundEventV1[];
  } | { ok: false; errors: z.ZodIssue[] };
  send(
    msg: OutboundMessageV1,
    ctx: SendContext,
  ): Promise<{ ok: true; value: { providerMessageId: string | null } } | { ok: false; error: { code: string; message: string; retryable: boolean } }>;
  sendTyping?(conversationRef: string, on: boolean): Promise<void>;
  fetchStatus?(providerMessageId: string): Promise<Result<string, string>>;
}

export interface LLMPort {
  generateStructured<T>(args: {
    role: string;
    schema: z.ZodType<T>;
    messages: Array<{ role: string; content: string }>;
    tools?: Array<{ name: string; parameters: z.ZodType }>;
  }): Promise<Result<T, { code: string; message: string }>>;
}

export interface DataSourcePort {
  introspect(config: unknown): Promise<Result<unknown, { code: string; message: string }>>;
  pull(config: unknown, cursor: unknown | null): AsyncIterable<unknown>;
  healthcheck(config: unknown): Promise<Result<true, { code: string; message: string }>>;
}

export interface RealtimePort {
  publish(channel: string, event: RealtimeEventV1): Promise<void>;
  issueToken(principal: { organizationId: string; membershipId?: string }): Promise<{ token: string; channel: string }>;
}

export interface JobPort {
  /** `at` retrasa el evento hasta esa hora (el reintento del outbox). Sin `at`, se emite ya. */
  emit(event: { id: string; name: string; data: unknown; at?: Date }): Promise<void>;
}

export interface SecretsPort {
  get(ref: { organizationId: string; name: string }): Promise<string>;
}

/** Metadatos de un secreto: nunca el valor. Lo que puede mostrar la UI. */
export interface SecretMeta {
  name: string;
  keyVersion: number;
  fingerprint: string | null;
  createdAt: Date;
}

/**
 * Escritura y administración de secretos de nivel 1 (docs/06, sección 4.2). Solo lo usa la
 * administración de la instancia (setup y pantallas de canales e IA). Nunca devuelve valores.
 */
export interface SecretsAdminPort {
  /** Guarda un valor nuevo. Si había uno activo con el mismo nombre, lo revoca en la misma transacción. */
  put(
    ref: { organizationId: string; name: string },
    plaintext: string,
    actor: { membershipId: string | null },
  ): Promise<{ replaced: boolean; fingerprint: string; keyVersion: number }>;
  meta(ref: { organizationId: string; name: string }): Promise<SecretMeta | null>;
  revoke(ref: { organizationId: string; name: string }): Promise<boolean>;
}

export interface Clock {
  now(): Date;
}

/**
 * Unidad de trabajo: ejecuta `fn` con repositorios ligados a una única transacción. Si `fn` lanza,
 * no queda nada escrito. En mock no hay transacciones (es un no-op que pasa los mismos
 * repositorios); en db es BEGIN/COMMIT con la conexión de transacción. Dentro de `fn` usa solo
 * los repositorios que recibe: llamar a la conexión general desde dentro bloquearía la base.
 */
export interface UnitOfWork<R> {
  run<T>(fn: (repos: R) => Promise<T>): Promise<T>;
}

export interface IdGenerator {
  next(): string;
}

export interface Principal {
  organizationId: string;
  membershipId?: string;
  role?: string;
}

/* ------------------------------------------------------------------ */
/*  Almacenamiento de medios (docs/08-plan-historial-completo.md §3.4) */
/* ------------------------------------------------------------------ */

/** Plan de subida devuelto por el adaptador. Ver `MediaUploadPlan` en contracts. */
export interface MediaUploadPlanResult {
  alreadyStored: boolean;
  mode: "direct" | "local" | null;
  uploadId: string | null;
  partSize: number | null;
  parts: Array<{ partNumber: number; url: string; expiresAt: string }>;
}

/**
 * Puerto de almacenamiento de medios. El núcleo solo conoce esta interfaz; los adaptadores
 * (`fs` local, `s3` para R2/S3/MinIO) viven en `packages/media-storage`.
 * Las claves son estables: `media/<organizationId>/<sha256>`. Escribir dos veces la misma clave
 * con el mismo contenido es un no-op.
 */
export interface MediaStoragePort {
  exists(objectKey: string): Promise<boolean>;
  /** Planifica la subida. Multipart en S3/R2 cuando el tamaño lo requiere; `local` en fs. */
  planUpload(objectKey: string, input: { fileSize: number; mimeType: string }): Promise<MediaUploadPlanResult>;
  /** Cierra una subida multipart. No-op en subidas de una sola parte o locales. */
  completeUpload(objectKey: string, input: { uploadId: string | null; parts: Array<{ partNumber: number; etag: string }> }): Promise<void>;
  /** Cancela una subida multipart abierta (no deja partes huérfanas). No-op si no hay uploadId. */
  abortUpload(objectKey: string, uploadId: string | null): Promise<void>;
  /** URL de lectura de vida corta para el navegador. */
  readUrl(objectKey: string, ttlSeconds: number): Promise<string>;
  delete(objectKey: string): Promise<void>;
}

/* ------------------------------------------------------------------ */
/*  Control y progreso de la importación de historial                  */
/* ------------------------------------------------------------------ */

/**
 * Puerto de la importación de historial del canal. El núcleo no ejecuta la cola (vive en el
 * gateway); solo lee el progreso que el gateway reporta y encola las órdenes del operador
 * (pausar, reanudar, reintentar fallidos) para que el gateway las recoja en su siguiente sondeo.
 */
export interface HistoryImportPort {
  /** Último progreso reportado por el gateway para el canal, o null si nunca se reportó. */
  readProgress(organizationId: string, channelId: string): Promise<HistoryProgress | null>;
  /** Guarda una orden de control pendiente para el gateway del canal. */
  enqueueControl(
    organizationId: string,
    channelId: string,
    command: HistoryControlCommand,
    requestedAt: Date,
  ): Promise<void>;
}

/** Estados de un objeto de medios en la base (espejo de media_object_status). */
export type MediaObjectState = "uploading" | "stored" | "missing" | "deleted";

/**
 * Registro de objetos de medios en la base (tabla media_objects). Permite el barrido de retención y
 * saber si un medio está completo. Lo implementa packages/db; el núcleo no conoce la tabla.
 */
export interface MediaObjectPort {
  /** Registra el objeto (idempotente por clave). Si ya existe, no cambia su estado. */
  record(
    organizationId: string,
    input: { objectKey: string; sha256: string; mimeType: string; fileSize: number; status: MediaObjectState; uploadId: string | null },
  ): Promise<void>;
  setStatus(organizationId: string, objectKey: string, status: MediaObjectState): Promise<void>;
}
