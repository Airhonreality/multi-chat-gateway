import { randomBytes } from "node:crypto";
import { chmodSync, linkSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync, type Stats } from "node:fs";
import * as path from "node:path";

/*
 * Token de control del gateway (D47, D17). Este módulo es el único que crea o lee `<GATEWAY_DATA_DIR>/control-token`:
 * - config.ts lo lee para las rutas de control (server.ts) y para la pasada R (F4, D47), que debe importar leerTokenControl.
 * - index.ts lo crea una sola vez si falta, al arrancar.
 * - scripts/gateway-control.sh lo consulta a través de scripts/control-token.ts (no tiene lector propio).
 * Nunca se imprime ni se registra su contenido: los avisos llevan la ruta y el motivo, no el valor.
 */

/** Nombre del fichero dentro de la carpeta de datos del gateway. */
export const CONTROL_TOKEN_FILE = "control-token";

/** Longitud mínima del token en caracteres (D47). */
export const CONTROL_TOKEN_MIN_LENGTH = 32;

/** Permisos exigidos: solo el dueño lee y escribe (D47). */
const CONTROL_TOKEN_MODE = 0o600;

/** Por qué el token no se usa. Ni el fichero ni el valor aparecen en el motivo. */
export type MotivoNoUtilizable = "permisos" | "longitud" | "no_regular" | "ilegible";

export type EstadoTokenControl =
  | { estado: "ok"; archivo: string; token: string }
  | { estado: "ausente"; archivo: string }
  | { estado: "no_utilizable"; archivo: string; motivo: MotivoNoUtilizable };

export function controlTokenPath(dataDir: string): string {
  return path.join(dataDir, CONTROL_TOKEN_FILE);
}

/** 256 bits aleatorios en base64url (43 caracteres). */
export function generarTokenControl(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * Crea el token si el fichero no existe. Nunca sobrescribe: se escribe a un temporal 0600 y se publica con un enlace
 * duro, que falla si el destino ya existe. Así nadie ve un fichero a medias y un token existente no se pisa.
 * Devuelve "creado" o "existente". Si no puede escribir, lanza el error del sistema (sin contenido del token).
 */
export function crearTokenControlSiFalta(
  dataDir: string,
  generar: () => string = generarTokenControl,
): "creado" | "existente" {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const destino = controlTokenPath(dataDir);
  if (lstatSync(destino, { throwIfNoEntry: false }) !== undefined) return "existente";
  const temporal = `${destino}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(temporal, generar(), { mode: CONTROL_TOKEN_MODE, flag: "wx" });
    // El umask solo puede quitar bits: se fija el modo para que el resultado no dependa del entorno.
    chmodSync(temporal, CONTROL_TOKEN_MODE);
    try {
      linkSync(temporal, destino);
      return "creado";
    } catch (error) {
      if ((error as { code?: unknown }).code === "EEXIST") return "existente";
      throw error;
    }
  } finally {
    rmSync(temporal, { force: true });
  }
}

/**
 * Lee el token para el gateway. Solo se usa si el fichero es regular, tiene exactamente 0600 y al menos 32 caracteres
 * (sin los espacios de los extremos). En cualquier otro caso devuelve el motivo y no lo usa. No modifica el fichero.
 */
export function leerTokenControl(dataDir: string): EstadoTokenControl {
  const archivo = controlTokenPath(dataDir);
  let info: Stats | undefined;
  try {
    info = lstatSync(archivo, { throwIfNoEntry: false });
  } catch {
    return { estado: "no_utilizable", archivo, motivo: "ilegible" };
  }
  if (info === undefined) return { estado: "ausente", archivo };
  if (!info.isFile()) return { estado: "no_utilizable", archivo, motivo: "no_regular" };
  if ((info.mode & 0o777) !== CONTROL_TOKEN_MODE) return { estado: "no_utilizable", archivo, motivo: "permisos" };
  let token: string;
  try {
    token = readFileSync(archivo, "utf8").trim();
  } catch {
    return { estado: "no_utilizable", archivo, motivo: "ilegible" };
  }
  if (token.length < CONTROL_TOKEN_MIN_LENGTH) return { estado: "no_utilizable", archivo, motivo: "longitud" };
  return { estado: "ok", archivo, token };
}

/** Token que acepta el servidor de control. null = las rutas de control responden 503 (server.ts). */
export function tokenParaServidor(estado: EstadoTokenControl): string | null {
  return estado.estado === "ok" ? estado.token : null;
}

/** Lo mínimo del logger que usa este módulo (el logger de pino lo cumple). */
export interface RegistroControl {
  info(obj: Record<string, unknown>, msg: string): void;
  warn(obj: Record<string, unknown>, msg: string): void;
}

/** Deja un aviso con la ruta y el motivo cuando el token no se usa. Con un token utilizable no escribe nada. */
export function registrarEstadoControl(estado: EstadoTokenControl, registro: RegistroControl): void {
  if (estado.estado === "ok") return;
  if (estado.estado === "ausente") {
    registro.warn({ archivo: estado.archivo }, "gateway.control_token_ausente");
    return;
  }
  registro.warn({ archivo: estado.archivo, motivo: estado.motivo }, "gateway.control_token_no_utilizable");
}
