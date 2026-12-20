/*
 * CLI del token de control (D47) para scripts/gateway-control.sh. Usa el mismo módulo que el gateway (src/control-token.ts),
 * así que el launcher no tiene lector propio.
 *   leer      Escribe el token en stdout, solo si es utilizable. Si no lo es, escribe el motivo en stderr y sale con 1.
 *   crear     Crea el token si falta y nunca lo sobrescribe. Escribe en stdout "creado: <ruta>" o "existente: <ruta>".
 *   asegurar  Crea el token si falta y lo comprueba: es lo que usa el script al arrancar, parar o reiniciar. Si es
 *             utilizable, escribe el token en stdout y sale con 0 (ya existía) o con 3 (acaba de crearse; el aviso va a
 *             stderr). Si el fichero existe y no es utilizable, escribe el motivo en stderr y sale con 1: no lo corrige
 *             ni lo sustituye.
 * Variable: GATEWAY_DATA_DIR (carpeta de datos del gateway). Solo `leer` y `asegurar` escriben el token, y lo hacen en
 * stdout para que el script lo capture: el token nunca va a un log ni a la salida de la operación.
 */
import {
  CONTROL_TOKEN_MIN_LENGTH,
  controlTokenPath,
  crearTokenControlSiFalta,
  leerTokenControl,
  type EstadoTokenControl,
} from "../src/control-token";

type NoUtilizable = Exclude<EstadoTokenControl, { estado: "ok" }>;

function mensajeNoUtilizable(estado: NoUtilizable): string {
  if (estado.estado === "ausente") {
    return `No hay token de control en ${estado.archivo}. Lo crea gateway-control.sh start (o gateway-control.sh token-init).`;
  }
  switch (estado.motivo) {
    case "permisos":
      return `El token de control ${estado.archivo} tiene permisos distintos de 0600 y no se usa. Corrígelos con: chmod 600 ${estado.archivo}`;
    case "longitud":
      return `El token de control ${estado.archivo} tiene menos de ${CONTROL_TOKEN_MIN_LENGTH} caracteres y no se usa. Retíralo a mano y vuelve a arrancar: start crea uno nuevo.`;
    case "no_regular":
      return `El token de control ${estado.archivo} no es un fichero normal (¿enlace simbólico?) y no se usa.`;
    case "ilegible":
      return `El token de control ${estado.archivo} no se puede leer y no se usa.`;
  }
}

/** Códigos de salida de `asegurar`: el script los distingue para registrar la creación del token. */
const SALIDA_CREADO = 3;
const SALIDA_NO_UTILIZABLE = 1;

/**
 * Crea el token si falta y lo comprueba. Con token utilizable escribe el token en stdout y sale con 0 si ya existía, o con
 * SALIDA_CREADO si acaba de crearse. Si el fichero existe y no es utilizable, no lo toca: el motivo va a stderr.
 */
function asegurar(dataDir: string): number {
  try {
    const creado = crearTokenControlSiFalta(dataDir) === "creado";
    const estado = leerTokenControl(dataDir);
    if (estado.estado !== "ok") {
      process.stderr.write(`${mensajeNoUtilizable(estado)}\n`);
      return SALIDA_NO_UTILIZABLE;
    }
    if (creado) process.stderr.write(`Token de control creado en ${estado.archivo} (permisos 0600).\n`);
    process.stdout.write(estado.token);
    return creado ? SALIDA_CREADO : 0;
  } catch (error) {
    process.stderr.write(`No se pudo leer o crear el token de control: ${(error as Error).message}\n`);
    return SALIDA_NO_UTILIZABLE;
  }
}

function main(argumentos: string[]): number {
  const dataDir = process.env.GATEWAY_DATA_DIR ?? "./data";
  const [orden] = argumentos;
  if (orden === "asegurar") return asegurar(dataDir);
  try {
    if (orden === "leer") {
      const estado = leerTokenControl(dataDir);
      if (estado.estado === "ok") {
        process.stdout.write(estado.token);
        return 0;
      }
      process.stderr.write(`${mensajeNoUtilizable(estado)}\n`);
      return 1;
    }
    if (orden === "crear") {
      const resultado = crearTokenControlSiFalta(dataDir);
      process.stdout.write(`${resultado === "creado" ? "creado" : "existente"}: ${controlTokenPath(dataDir)}\n`);
      return 0;
    }
  } catch (error) {
    process.stderr.write(`No se pudo leer o crear el token de control: ${(error as Error).message}\n`);
    return 1;
  }
  process.stderr.write("Uso: control-token.ts leer | crear | asegurar\n");
  return 2;
}

process.exitCode = main(process.argv.slice(2));
