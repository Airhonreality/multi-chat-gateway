import * as path from "node:path";
import { readStoredConfig, StoredConfigUnreadableError, storedConfigPath, type StoredGatewayConfig } from "./pairing";
import { leerTokenControl, type EstadoTokenControl } from "./control-token";

/**
 * Ajustes de la importación de historial (docs/08-plan-historial-completo.md, §6).
 *
 * Variables de entorno (todas opcionales):
 * - GATEWAY_HISTORY_SYNC                  "false" desactiva la sincronización de historial y el backfill. Por defecto: activo.
 * - GATEWAY_HISTORY_CHAT_CONCURRENCY      Chats en backfill a la vez. Por defecto 1.
 * - GATEWAY_HISTORY_MEDIA_CONCURRENCY     Descargas/subidas de medios simultáneas. Por defecto 6 (antes 3; ver abajo).
 * - GATEWAY_HISTORY_MEDIA_RETENTION_DAYS  Ventana de retención de medios en WhatsApp. Un medio de un mensaje más antiguo
 *                                         que esto no se descarga: pide el reenvío al teléfono como cualquier medio sin
 *                                         URL (D1). 0 desactiva la regla. Por defecto 30.
 * - GATEWAY_HISTORY_BLOCK_SIZE            Mensajes por llamada a fetchMessageHistory (1–50). Por defecto 50.
 * - GATEWAY_HISTORY_PAUSE_MIN_MS          Pausa mínima entre bloques de backfill. Por defecto 1000.
 * - GATEWAY_HISTORY_PAUSE_MAX_MS          Pausa máxima entre bloques de backfill. Por defecto 3000.
 * - GATEWAY_HISTORY_MAX_MESSAGES_PER_CHAT Límite de profundidad por chat (0 = sin límite). Por defecto 0.
 * - GATEWAY_HISTORY_MAX_ATTEMPTS          Intentos de red por elemento. Al agotarlos, un medio pide el reenvío al teléfono
 *                                         una vez (D1) y no pasa a dead. Por defecto 5.
 * - GATEWAY_HISTORY_BACKOFF_BASE_MS       Base del backoff exponencial. Por defecto 2000.
 * - GATEWAY_HISTORY_BACKOFF_MAX_MS        Tope del backoff. Por defecto 900000 (15 min).
 * - GATEWAY_HISTORY_RESPONSE_TIMEOUT_MS   Espera máxima de la respuesta ON_DEMAND. Por defecto 120000.
 * - GATEWAY_HISTORY_MAX_MEDIA_MB          Tamaño máximo de un medio a descargar. Por defecto 100.
 * - GATEWAY_HISTORY_UPLOAD_TIMEOUT_MS     Tiempo máximo de cada PUT de subida de medio (mín. 1000). Al agotarse
 *                                         cuenta como fallo de infraestructura. Por defecto 60000.
 * - GATEWAY_HISTORY_DISCONNECT_LIMIT      Desconexiones que disparan la pausa automática. Por defecto 3.
 * - GATEWAY_HISTORY_DISCONNECT_WINDOW_MS  Ventana para contar desconexiones. Por defecto 600000 (10 min).
 * - GATEWAY_HISTORY_RESEND_PER_MINUTE     Reenvíos al teléfono por minuto (cuota de D1, DP11). Por defecto 10.
 * - GATEWAY_HISTORY_MEDIA_PHASE_CAP_MS    Tope de un medio en en_espera_infra o pidiendo_reenvio (I-F1). Por defecto 3600000.
 * - GATEWAY_HISTORY_INFRA_RECONNECT_LIMIT Reconexiones del socket sin descarga que llevan un medio a pedir reenvío. Por defecto 3.
 * - GATEWAY_HISTORY_PREFER_PN             "true" pide el historial de un @lid por su número si el mapeo es conocido.
 *                                         Por defecto: false (se pide con el JID tal como llegó).
 *                                         Sin respaldo medido: ver docs/ux-review/experimentos/2026-12-15-identidad-lid-pn.md.
 *
 * Alta por código de dispositivo (ADR-017): sin configuración ni GATEWAY_PAIRING_CODE, el gateway pide un código a
 *                         APP_URL, lo imprime y espera a que se apruebe en Canales. GATEWAY_DEVICE_PAIRING=false lo desactiva.
 *
 * Emparejamiento (D1), camino antiguo que se mantiene por compatibilidad:
 * - GATEWAY_PAIRING_CODE  Código de un solo uso generado en Canales. Al arrancar, si no hay configuración
 *                         guardada, el gateway lo canjea y guarda <GATEWAY_DATA_DIR>/gateway.json (0600, cifrado
 *                         con una clave ligada a este equipo; ver pairing.ts). Un código usado no se persiste.
 *                         Las variables de configuración, si existen, tienen prioridad sobre ese archivo.
 *
 * Control local (D47): el Bearer de /api/gateway/history/* sale de <GATEWAY_DATA_DIR>/control-token (0600, al menos
 *                      32 caracteres; el gateway lo crea la primera vez). GATEWAY_CONTROL_TOKEN ya no se lee.
 *                      Sin token utilizable, esas rutas devuelven 503 y el servidor solo escucha en 127.0.0.1.
 *                      Lector único: control-token.ts.
 */
export interface HistoryConfig {
  enabled: boolean;
  chatConcurrency: number;
  mediaConcurrency: number;
  blockSize: number;
  pauseMinMs: number;
  pauseMaxMs: number;
  maxMessagesPerChat: number;
  /**
   * Tope de mensajes de historial en la etapa de un chat (D142). Al alcanzarlo, la etapa se vuelca a la cola como bloque
   * ascendente aunque el chat no haya terminado: acota la base en chats enormes a costa de un orden parcial. El volcado es
   * síncrono: medido, 20.000 filas bloquean el bucle de eventos ~0,4 s y 200.000 unos 3,2 s (MCG_PRUEBA_CARGA=1).
   */
  stageMaxPerChat: number;
  maxAttempts: number;
  backoffBaseMs: number;
  backoffMaxMs: number;
  responseTimeoutMs: number;
  maxMediaBytes: number;
  /** Ventana de retención de medios en WhatsApp, en ms. 0 = regla desactivada. */
  mediaRetentionMs: number;
  /** Tiempo máximo de cada PUT de subida de medio, en ms. */
  uploadTimeoutMs: number;
  /**
   * Tiempo máximo de cada operación de medio con WhatsApp (descarga y reenvío de placeholder), en ms. Al vencer, el
   * elemento vuelve a pendiente con motivo de infraestructura: no se da el medio por perdido ni se gasta un intento.
   */
  mediaDownloadTimeoutMs: number;
  disconnectLimit: number;
  disconnectWindowMs: number;
  /** Si true, un @lid con número conocido se pide por número (identity.ts). Por defecto false. */
  preferPn: boolean;
  /** Reenvíos al teléfono por minuto (cuota de D1, DP11). */
  resendPerMinute: number;
  /** Tope de permanencia de un medio en en_espera_infra y en pidiendo_reenvio, en ms (I-F1). */
  mediaPhaseCapMs: number;
  /** Reconexiones del socket sin descarga que llevan un medio a pidiendo_reenvio (infra_agotada). */
  infraReconnectLimit: number;
}

export interface GatewayConfig {
  appUrl: string;
  gatewayId: string;
  sharedSecret: string;
  encryptionKey: Buffer;
  organizationId: string;
  channelId: string;
  port: number;
  dataDir: string;
  sessionDir: string;
  sessionFile: string;
  pollIntervalMs: number;
  heartbeatIntervalMs: number;
  history: HistoryConfig;
  /** Estado del token de control (control-token.ts). Solo el estado "ok" da un token utilizable. */
  control: EstadoTokenControl;
  logLevel: string;
}

/** Variable de entorno (prioridad) o, si falta, el valor del emparejamiento guardado en `<dataDir>/gateway.json`. */
function requiredSetting(
  name: string,
  stored: StoredGatewayConfig | null,
  field: keyof StoredGatewayConfig,
  unreadableFile: string | null,
): string {
  const value = process.env[name];
  if (value !== undefined && value.length > 0) return value;
  const fallback = stored?.[field];
  if (fallback) return fallback;
  if (unreadableFile !== null) throw new StoredConfigUnreadableError(unreadableFile);
  throw new Error(`Variable de entorno requerida: ${name}`);
}

function parsePositiveMs(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.length === 0) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
}

/** Entero no negativo; valores no válidos devuelven el valor por defecto. */
function parseIntEnv(name: string, fallback: number, min: number, max = Number.MAX_SAFE_INTEGER): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim().length === 0) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) return fallback;
  return parsed;
}

export function loadHistoryConfig(): HistoryConfig {
  const pauseMinMs = parseIntEnv("GATEWAY_HISTORY_PAUSE_MIN_MS", 1_000, 0);
  const pauseMaxMs = Math.max(pauseMinMs, parseIntEnv("GATEWAY_HISTORY_PAUSE_MAX_MS", 3_000, 0));
  return {
    enabled: process.env.GATEWAY_HISTORY_SYNC !== "false",
    chatConcurrency: parseIntEnv("GATEWAY_HISTORY_CHAT_CONCURRENCY", 1, 1, 10),
    // 6 y no 3: tras la regla de retención, el cuello de botella de los medios recientes caducados es la espera de
    // reenvío (120 s por medio). Con 3 el ritmo es ~1,5 medios/min; con 6, ~3/min. Techo de memoria: 6 x 100 MB.
    mediaConcurrency: parseIntEnv("GATEWAY_HISTORY_MEDIA_CONCURRENCY", 6, 1, 20),
    blockSize: parseIntEnv("GATEWAY_HISTORY_BLOCK_SIZE", 50, 1, 50),
    pauseMinMs,
    pauseMaxMs,
    maxMessagesPerChat: parseIntEnv("GATEWAY_HISTORY_MAX_MESSAGES_PER_CHAT", 0, 0),
    stageMaxPerChat: parseIntEnv("GATEWAY_HISTORY_STAGE_MAX_PER_CHAT", 20_000, 1),
    maxAttempts: parseIntEnv("GATEWAY_HISTORY_MAX_ATTEMPTS", 5, 1),
    backoffBaseMs: parseIntEnv("GATEWAY_HISTORY_BACKOFF_BASE_MS", 2_000, 1),
    backoffMaxMs: parseIntEnv("GATEWAY_HISTORY_BACKOFF_MAX_MS", 900_000, 1),
    responseTimeoutMs: parseIntEnv("GATEWAY_HISTORY_RESPONSE_TIMEOUT_MS", 120_000, 1_000),
    maxMediaBytes: parseIntEnv("GATEWAY_HISTORY_MAX_MEDIA_MB", 100, 1) * 1024 * 1024,
    mediaRetentionMs: parseIntEnv("GATEWAY_HISTORY_MEDIA_RETENTION_DAYS", 30, 0) * 86_400_000,
    uploadTimeoutMs: parseIntEnv("GATEWAY_HISTORY_UPLOAD_TIMEOUT_MS", 60_000, 1_000),
    mediaDownloadTimeoutMs: parseIntEnv("GATEWAY_HISTORY_MEDIA_DOWNLOAD_TIMEOUT_MS", 300_000, 1_000),
    disconnectLimit: parseIntEnv("GATEWAY_HISTORY_DISCONNECT_LIMIT", 3, 1),
    disconnectWindowMs: parseIntEnv("GATEWAY_HISTORY_DISCONNECT_WINDOW_MS", 600_000, 1_000),
    preferPn: process.env.GATEWAY_HISTORY_PREFER_PN === "true",
    resendPerMinute: parseIntEnv("GATEWAY_HISTORY_RESEND_PER_MINUTE", 10, 1),
    mediaPhaseCapMs: parseIntEnv("GATEWAY_HISTORY_MEDIA_PHASE_CAP_MS", 3_600_000, 1_000),
    infraReconnectLimit: parseIntEnv("GATEWAY_HISTORY_INFRA_RECONNECT_LIMIT", 3, 1),
  };
}

export function loadConfig(): GatewayConfig {
  const dataDir = process.env.GATEWAY_DATA_DIR ?? "./data";
  let stored: StoredGatewayConfig | null = null;
  let unreadableFile: string | null = null;
  try {
    stored = readStoredConfig(dataDir);
  } catch (error) {
    if (!(error instanceof StoredConfigUnreadableError)) throw error;
    unreadableFile = storedConfigPath(dataDir);
  }
  const appUrl = requiredSetting("APP_URL", stored, "appUrl", unreadableFile).replace(/\/$/, "");
  const gatewayId = requiredSetting("GATEWAY_ID", stored, "gatewayId", unreadableFile);
  const sharedSecret = requiredSetting("GATEWAY_SHARED_SECRET", stored, "sharedSecret", unreadableFile);
  const encryptionKey = Buffer.from(requiredSetting("GATEWAY_ENCRYPTION_KEY", stored, "encryptionKey", unreadableFile), "base64");
  if (encryptionKey.length !== 32) {
    throw new Error("GATEWAY_ENCRYPTION_KEY debe tener 32 bytes codificados en base64");
  }
  const organizationId = requiredSetting("GATEWAY_ORGANIZATION_ID", stored, "organizationId", unreadableFile);
  const channelId = requiredSetting("GATEWAY_CHANNEL_ID", stored, "channelId", unreadableFile);
  return {
    appUrl,
    gatewayId,
    sharedSecret,
    encryptionKey,
    organizationId,
    channelId,
    port: Number(process.env.PORT ?? 8080),
    dataDir,
    sessionDir: path.join(dataDir, "sessions", gatewayId),
    sessionFile: path.join(dataDir, `session-${gatewayId}.json.enc`),
    pollIntervalMs: parsePositiveMs("GATEWAY_POLL_INTERVAL_MS", 5_000),
    heartbeatIntervalMs: parsePositiveMs("GATEWAY_HEARTBEAT_INTERVAL_MS", 30_000),
    history: loadHistoryConfig(),
    control: leerTokenControl(dataDir),
    logLevel: process.env.LOG_LEVEL ?? "info",
  };
}
