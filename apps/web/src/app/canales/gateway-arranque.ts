import * as path from "node:path";
import { interpretarPuertoGateway } from "./gateway-puerto";

/*
 * Arranque del gateway Baileys desde la propia app (botón "Conectar WhatsApp"). Lógica pura: no toca
 * procesos ni disco. El proceso real lo lanza gateway-proceso.ts con estos mismos datos.
 *
 * Reglas:
 * - Sin shell: el comando y sus argumentos van en arrays.
 * - El código de emparejamiento va solo en el entorno del hijo (GATEWAY_PAIRING_CODE), nunca en argv.
 * - El hijo hereda solo una lista blanca de variables de la app: no recibe los secretos de la app.
 * - Los datos de la salida del hijo pasan por un saneado que quita el código antes de llegar al log.
 */

export const GATEWAY_PACKAGE = "gateway-baileys";
/** Fichero (en MCG_STATE_DIR) con el PID del gateway. Solo el PID, nunca el código. */
export const GATEWAY_PID_FILE = "gateway.pid";
/** Configuración de emparejamiento cifrada que guarda el gateway en su carpeta de datos (ver pairing.ts). */
export const GATEWAY_CONFIG_FILE = "gateway.json";

/** Variables de la app que el gateway y el script necesitan (rutas de pnpm, usuario, idioma, carpetas de estado). */
const ENTORNO_HEREDADO = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "LANG",
  "LC_ALL",
  "PNPM_HOME",
  "XDG_DATA_HOME",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_STATE_HOME",
  "MCG_STATE_DIR",
  "MCG_RUN_DIR",
  // Perfil de prueba aparte (scripts/launcher, --perfil): puerto del gateway y carpetas de captura propias. Sin
  // perfil no están definidas y el comportamiento es el de siempre.
  "MCG_GATEWAY_PORT",
  "MCG_CAPTURE_DIR",
  "MCG_CAPTURE_COLD_DIR",
] as const;

/** Operador con el que la app web pide arrancar o parar el gateway (MCG_OPERATOR, obligatoria en el script). */
export const OPERADOR_APP_WEB = "app-web";

/** Subcomandos de scripts/gateway-control.sh que usa la app. El script es el único dueño del arranque. */
export type SubcomandoControl = "start" | "stop" | "status";

export interface ArranqueGateway {
  comando: string;
  argumentos: string[];
  cwd: string;
  entorno: Record<string, string>;
}

/** Ruta absoluta del script que arranca y para el gateway (apps/gateway-baileys/scripts/gateway-control.sh). */
export function rutaControlGateway(repoDir: string): string {
  return path.join(repoDir, "apps", GATEWAY_PACKAGE, "scripts", "gateway-control.sh");
}

/** Carpeta de datos del gateway: la variable MCG_GATEWAY_DATA_DIR o, por defecto, la del gateway del repo. */
export function dataDirDeGateway(repoDir: string, dataDirPersonalizada?: string): string {
  return dataDirPersonalizada && dataDirPersonalizada.length > 0 ? dataDirPersonalizada : path.join(repoDir, "apps", GATEWAY_PACKAGE, "data");
}

/**
 * Comando para el script de control (start, stop o status). Sin shell: se ejecuta el script directamente. El
 * entorno es la lista blanca de la app más el operador. El código de emparejamiento solo viaja con start.
 */
export function construirComandoControl(input: {
  repoDir: string;
  subcomando: SubcomandoControl;
  entornoApp: Record<string, string | undefined>;
  appUrl?: string;
  codigo?: string;
  /** Carpeta de datos alternativa (MCG_GATEWAY_DATA_DIR). Por defecto la del gateway del repo. */
  dataDir?: string;
}): ArranqueGateway {
  const entorno: Record<string, string> = {};
  for (const clave of ENTORNO_HEREDADO) {
    const valor = input.entornoApp[clave];
    if (valor) entorno[clave] = valor;
  }
  entorno.MCG_OPERATOR = OPERADOR_APP_WEB;
  if (input.appUrl !== undefined) entorno.APP_URL = input.appUrl.replace(/\/$/, "");
  if (input.codigo !== undefined) entorno.GATEWAY_PAIRING_CODE = input.codigo;
  // Misma carpeta de datos que tenía `pnpm --filter gateway-baileys dev` (no cambia la sesión guardada).
  entorno.GATEWAY_DATA_DIR = dataDirDeGateway(input.repoDir, input.dataDir);
  return {
    comando: rutaControlGateway(input.repoDir),
    argumentos: [input.subcomando],
    cwd: input.repoDir,
    entorno,
  };
}

/**
 * Arranque del gateway: `gateway-control.sh start`. El script sale enseguida y el gateway queda desacoplado. El
 * gateway recibe siempre PORT: el de MCG_GATEWAY_PORT o 8080. Un MCG_GATEWAY_PORT no válido lanza error (no se
 * cambia en silencio por 8080).
 */
export function construirArranqueGateway(input: {
  repoDir: string;
  appUrl: string;
  codigo: string;
  entornoApp: Record<string, string | undefined>;
  /** Carpeta de datos alternativa (MCG_GATEWAY_DATA_DIR). Por defecto la del gateway del repo. */
  dataDir?: string;
}): ArranqueGateway {
  const puerto = interpretarPuertoGateway(input.entornoApp.MCG_GATEWAY_PORT);
  if (!puerto.ok) throw new Error(puerto.error);
  const arranque = construirComandoControl({
    repoDir: input.repoDir,
    subcomando: "start",
    entornoApp: input.entornoApp,
    appUrl: input.appUrl,
    codigo: input.codigo,
    dataDir: input.dataDir,
  });
  arranque.entorno.PORT = String(puerto.puerto);
  return arranque;
}

/** Salida de un subcomando del script (código de salida y texto de cada canal). */
export interface SalidaControl {
  codigo: number | null;
  stdout: string;
  stderr: string;
}

const ESPERA_STOP_AGOTADA = "WhatsApp no se detuvo a tiempo. Espera un minuto y vuelve a intentarlo.";
const ARRANQUE_SIN_MOTIVO = "No se pudo arrancar WhatsApp. Revisa el registro del gateway y vuelve a intentarlo.";

/** Primera línea útil de un texto, sin el código de emparejamiento. Null si no queda nada. */
function primeraLineaUtil(texto: string, codigo: string): string | null {
  for (const linea of texto.split("\n")) {
    const limpia = sanearLineaDelGateway(linea.trim(), codigo);
    if (limpia !== null && limpia.trim().length > 0) return limpia.trim();
  }
  return null;
}

/**
 * Lee la salida de `start`. Salida 0: el script tomó el lock y el gateway queda desacoplado (ok, con su pid). Salida
 * distinta de 0: el texto del script (el llamador decide si es "ya hay un gateway", leyendo status).
 */
export function interpretarStart(salida: SalidaControl, codigo: string): { ok: true; pid: number | null } | { ok: false; error: string } {
  if (salida.codigo === 0) {
    const pid = /\(pid (\d+)\)/.exec(salida.stdout)?.[1];
    return { ok: true, pid: pid ? Number(pid) : null };
  }
  return { ok: false, error: primeraLineaUtil(salida.stderr, codigo) ?? ARRANQUE_SIN_MOTIVO };
}

/** Lo que dice `status`: si hay gateway en marcha, su pid y si hay un proceso de este repo sin lock (legado). */
export function interpretarEstado(stdout: string): { enMarcha: boolean; pid: number | null; sinLock: number | null } {
  const enMarcha = /^Gateway en marcha/m.test(stdout);
  const pid = /^Gateway en marcha \(pid (\d+)/m.exec(stdout)?.[1];
  const sinLock = /^Aviso: gateway de este repo sin lock.*: pid (\d+)/m.exec(stdout)?.[1];
  return {
    enMarcha,
    pid: pid ? Number(pid) : null,
    sinLock: sinLock ? Number(sinLock) : null,
  };
}

/** Lee la salida de `stop`. Salida 0: parado (pid null si no había gateway). Distinta de 0: no paró a tiempo u otro motivo. */
export function interpretarStop(salida: SalidaControl, codigo: string): { ok: true; pid: number | null } | { ok: false; error: string } {
  if (salida.codigo === 0) {
    const pid = /\(pid (\d+)\)/.exec(salida.stdout)?.[1];
    return { ok: true, pid: pid ? Number(pid) : null };
  }
  if (/no terminó/.test(salida.stderr)) return { ok: false, error: ESPERA_STOP_AGOTADA };
  return { ok: false, error: primeraLineaUtil(salida.stderr, codigo) ?? ESPERA_STOP_AGOTADA };
}

/** Texto para un proceso de este repo sin lock: lo lanzó algo fuera del script y la app no lo mata. */
export function textoGatewayLegado(pid: number): string {
  return `Hay un gateway de este repo lanzado fuera del control (pid ${pid}). Páralo desde su terminal: la app no lo mata.`;
}

export interface RegistroGateway {
  pid: number;
  gatewayId: string;
  /** Momento de arranque (ms). Sin él no se considera atascado. */
  iniciadoMs?: number;
}

export type DecisionArranque =
  | { accion: "reutilizar"; pid: number }
  | { accion: "arrancar"; detenerPid: number | null };

/**
 * Reutilizar o arrancar. Regla principal: un gateway vivo NUNCA se mata por pulsar "Conectar" (el proceso
 * puede estar a medio escanear el QR o conectando). Solo se reemplaza si el operador pide reiniciar
 * explícitamente (`forzar`), o si el vivo pertenece a otro canal/gateway.
 * - Sin proceso vivo: se arranca uno nuevo.
 */
export function decidirArranque(input: {
  gatewayId: string;
  enMemoria: RegistroGateway | null;
  pidArchivo: number | null;
  estaVivo: (pid: number) => boolean;
  /** Ahora (ms). Se conserva por compatibilidad de llamada; ya no decide nada por sí solo. */
  ahoraMs?: number;
  /** Gateway ya en línea en la base de datos (informativo para el operador). */
  enLinea?: boolean;
  /** true solo si el operador elige "Reiniciar WhatsApp" (se pedirá un QR nuevo). */
  forzar?: boolean;
}): DecisionArranque {
  const { enMemoria, pidArchivo, estaVivo, gatewayId, forzar } = input;
  if (enMemoria !== null && estaVivo(enMemoria.pid)) {
    if (enMemoria.gatewayId !== gatewayId) return { accion: "arrancar", detenerPid: enMemoria.pid };
    if (!forzar) return { accion: "reutilizar", pid: enMemoria.pid };
    return { accion: "arrancar", detenerPid: enMemoria.pid };
  }
  if (pidArchivo !== null && estaVivo(pidArchivo)) {
    // Gateway vivo de una ejecución anterior de la app: se reutiliza (su QR o su sesión siguen válidos).
    if (!forzar) return { accion: "reutilizar", pid: pidArchivo };
    return { accion: "arrancar", detenerPid: pidArchivo };
  }
  return { accion: "arrancar", detenerPid: null };
}

const MARCA_OCULTA = "[oculto]";

/**
 * Saneado de una línea de la salida del gateway: quita el código de emparejamiento y descarta las líneas
 * que nombran la variable. Así el código nunca llega al log de la app, aunque el gateway lo imprimiera.
 */
export function sanearLineaDelGateway(linea: string, codigo: string): string | null {
  if (linea.includes("GATEWAY_PAIRING_CODE")) return null;
  if (codigo.length === 0) return linea;
  return linea.split(codigo).join(MARCA_OCULTA);
}
