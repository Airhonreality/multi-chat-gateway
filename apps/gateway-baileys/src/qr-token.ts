import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import * as path from "node:path";

/*
 * Token de la ruta del QR (GET /api/gateway/qr, ver server.ts). El gateway genera un secreto nuevo en cada arranque y lo
 * escribe en su carpeta de datos, en `qr-token`, con permisos 0600. La web lo lee de ese mismo fichero
 * (apps/web/src/app/canales/qr-token.ts) y lo envía como `Authorization: Bearer`. El valor no se imprime ni se registra.
 */

/** Nombre del fichero dentro de la carpeta de datos del gateway. La web usa el mismo nombre (QR_TOKEN_FILE en qr-token.ts). */
export const QR_TOKEN_FILE = "qr-token";

/** Lo mínimo del logger que usa este módulo (el logger de pino lo cumple). */
export interface RegistroTokenQr {
  error(obj: Record<string, unknown>, msg: string): void;
}

/** 256 bits aleatorios en base64url (43 caracteres). */
export function generarTokenQr(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * Escribe el token con permisos 0600 y devuelve la ruta del fichero. Se escribe a un temporal y se renombra, para que
 * nadie lea un token a medias. Si algo falla, borra el temporal y relanza el error.
 */
export function escribirTokenQr(dataDir: string, token: string): string {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const destino = path.join(dataDir, QR_TOKEN_FILE);
  const temporal = `${destino}.${process.pid}.tmp`;
  try {
    writeFileSync(temporal, token, { mode: 0o600 });
    chmodSync(temporal, 0o600);
    renameSync(temporal, destino);
  } catch (error) {
    rmSync(temporal, { force: true });
    throw error;
  }
  return destino;
}

/**
 * Genera y escribe el token del arranque. Si no se puede escribir, devuelve null: la ruta del QR responde 503 (sin
 * token no se entrega nada) y el resto del gateway sigue funcionando. El registro nunca incluye el token.
 */
export function prepararTokenQr(
  dataDir: string,
  registro: RegistroTokenQr,
  generar: () => string = generarTokenQr,
): string | null {
  const token = generar();
  try {
    escribirTokenQr(dataDir, token);
    return token;
  } catch (error) {
    registro.error({ error: String(error), archivo: QR_TOKEN_FILE }, "gateway.qr_token_no_escrito");
    return null;
  }
}
