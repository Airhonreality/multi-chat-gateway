import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/*
 * Servicio de usuario del gateway (systemd --user), registrado por scripts/launcher/install-gateway-service.sh
 * (ADR-017: el arranque es responsabilidad del host). Si está instalado, "Reiniciar" y "Desconectar" de Canales
 * controlan ese servicio y la app no lanza ningún proceso propio: así no hay un segundo gateway sobre la misma
 * sesión. Server only.
 *
 * Las rutas siguen al instalador: MCG_INSTALL_PREFIX (o HOME) y MCG_SYSTEMCTL son las mismas variables de prueba.
 */

export const NOMBRE_UNIDAD_GATEWAY = "multichatgateway-gateway.service";

type Entorno = Readonly<Record<string, string | undefined>>;

/** Ruta de la unidad de usuario, igual que la escribe el instalador. */
export function rutaUnidadGateway(env: Entorno = process.env): string {
  const base = env.MCG_INSTALL_PREFIX?.trim() || os.homedir();
  return path.join(base, ".config", "systemd", "user", NOMBRE_UNIDAD_GATEWAY);
}

/** Sí si el instalador registró el servicio del gateway en este equipo. */
export async function servicioGatewayInstalado(env: Entorno = process.env): Promise<boolean> {
  try {
    await fs.access(rutaUnidadGateway(env));
    return true;
  } catch {
    return false;
  }
}

export type ResultadoServicio = { ok: true } | { ok: false; error: string };

/** Ejecuta `systemctl --user <accion> <unidad>` sin shell. Devuelve el error de systemd legible, sin secretos. */
export function systemctlUsuario(accion: "restart" | "stop", env: Entorno = process.env): Promise<ResultadoServicio> {
  const binario = env.MCG_SYSTEMCTL?.trim() || "systemctl";
  return new Promise((resolve) => {
    execFile(binario, ["--user", accion, NOMBRE_UNIDAD_GATEWAY], { timeout: 60_000 }, (error, _stdout, stderr) => {
      if (!error) {
        resolve({ ok: true });
        return;
      }
      const detalle = String(stderr ?? "").trim() || error.message;
      resolve({ ok: false, error: `systemd no pudo ${accion === "restart" ? "reiniciar" : "parar"} el gateway: ${detalle}` });
    });
  });
}
