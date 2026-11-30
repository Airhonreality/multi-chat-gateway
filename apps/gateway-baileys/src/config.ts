import * as path from "node:path";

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
  logLevel: string;
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length === 0) {
    throw new Error(`Variable de entorno requerida: ${name}`);
  }
  return value;
}

function parsePositiveMs(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.length === 0) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
}

export function loadConfig(): GatewayConfig {
  const appUrl = requiredEnv("APP_URL").replace(/\/$/, "");
  const gatewayId = requiredEnv("GATEWAY_ID");
  const sharedSecret = requiredEnv("GATEWAY_SHARED_SECRET");
  const encryptionKey = Buffer.from(requiredEnv("GATEWAY_ENCRYPTION_KEY"), "base64");
  if (encryptionKey.length !== 32) {
    throw new Error("GATEWAY_ENCRYPTION_KEY debe tener 32 bytes codificados en base64");
  }
  const organizationId = requiredEnv("GATEWAY_ORGANIZATION_ID");
  const channelId = requiredEnv("GATEWAY_CHANNEL_ID");
  const dataDir = process.env.GATEWAY_DATA_DIR ?? "./data";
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
    logLevel: process.env.LOG_LEVEL ?? "info",
  };
}
