import { promises as fs } from "node:fs";
import * as path from "node:path";

/*
 * Token de la ruta del QR del gateway (solo servidor). El gateway lo escribe al arrancar en `<carpeta de datos>/qr-token`
 * con permisos 0600 (apps/gateway-baileys/src/qr-token.ts). La web lo lee de ese mismo fichero y lo envía como
 * `Authorization: Bearer` al pedir el QR. La carpeta de datos es MCG_GATEWAY_DATA_DIR o, por defecto, la del repo.
 */

/** Nombre del fichero dentro de la carpeta de datos del gateway. Debe coincidir con QR_TOKEN_FILE del gateway. */
export const QR_TOKEN_FILE = "qr-token";

/**
 * Lee el token del gateway. Devuelve null si no hay fichero, si está vacío o si es legible por grupo u otros (permisos
 * más abiertos que 0600): en ese caso no se usa, y la web trata al gateway como no alcanzable.
 */
export async function leerTokenQr(dataDir: string): Promise<string | null> {
  const ruta = path.join(dataDir, QR_TOKEN_FILE);
  try {
    const info = await fs.stat(ruta);
    if ((info.mode & 0o077) !== 0) return null;
    const token = (await fs.readFile(ruta, "utf8")).trim();
    return token.length > 0 ? token : null;
  } catch {
    return null;
  }
}
