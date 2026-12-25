import { spawn, type ChildProcess } from "node:child_process";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  construirArranqueGateway,
  construirComandoControl,
  decidirArranque,
  GATEWAY_CONFIG_FILE,
  GATEWAY_PID_FILE,
  interpretarEstado,
  interpretarStart,
  interpretarStop,
  textoGatewayLegado,
  type ArranqueGateway,
  type DecisionArranque,
  type RegistroGateway,
  type SalidaControl,
} from "./gateway-arranque";

/*
 * Proceso del gateway Baileys desde la app (server only). El dueño del proceso es scripts/gateway-control.sh: la app
 * NUNCA lanza el gateway directamente. Arrancar es `gateway-control.sh start` (sale enseguida; el gateway queda
 * desacoplado y con su lock), parar es `gateway-control.sh stop` y leer el estado es `status`. Si start se niega
 * porque ya hay un gateway en marcha, la app lee status y sigue con ese gateway: no es un error.
 *
 * El registro en globalThis solo recuerda el pid y el momento de arranque (para no mostrar un QR de una sesión vieja).
 * El código de emparejamiento solo viaja en el entorno del script y, de ahí, al gateway. No se escribe en disco.
 */

const ref = globalThis as typeof globalThis & {
  __mcgGatewayProceso?: RegistroGateway | null;
};

/** Tiempos máximos por subcomando. El script espera hasta 20 s a que el gateway suelte el lock al parar. */
const TIEMPO_START_MS = 60_000;
const TIEMPO_STOP_MS = 45_000;
const TIEMPO_STATUS_MS = 15_000;

const NO_EJECUTA_CONTROL = "No se pudo ejecutar el control del gateway (scripts/gateway-control.sh).";

/** Carpeta de runtime del script (pid y lock). Por defecto ~/.cache/mcg-run, la misma que usa gateway-control.sh. */
function carpetaRun(): string {
  return process.env.MCG_RUN_DIR?.trim() || path.join(os.homedir(), ".cache", "mcg-run");
}

function pidVivo(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as { code?: string }).code === "EPERM";
  }
}

function rutaPidFile(): string {
  return path.join(carpetaRun(), GATEWAY_PID_FILE);
}

async function leerPidArchivo(): Promise<number | null> {
  try {
    const pid = Number((await fs.readFile(rutaPidFile(), "utf8")).trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function procesoEnMemoria(): RegistroGateway | null {
  const proceso = ref.__mcgGatewayProceso ?? null;
  if (proceso && !pidVivo(proceso.pid)) {
    ref.__mcgGatewayProceso = null;
    return null;
  }
  return proceso;
}

/** Sí si el gateway lanzado por esta app sigue vivo. Lo usa la página para mostrar "Arrancando…". */
export function gatewayArrancado(): boolean {
  return procesoEnMemoria() !== null;
}

/**
 * Momento en que arrancó el gateway lanzado por esta app (null si no hay proceso en memoria o si se reutilizó uno
 * que no arrancó desde esta app). Un QR anterior a este momento pertenece a una sesión vieja y no se muestra.
 */
export function gatewayArrancadoDesde(): Date | null {
  const proceso = procesoEnMemoria();
  return proceso && proceso.iniciadoMs !== undefined ? new Date(proceso.iniciadoMs) : null;
}

/**
 * Ejecuta un subcomando del script sin shell y espera a que salga. Devuelve su código y sus salidas. Si no se puede
 * ejecutar o se agota el tiempo, devuelve un código null con un texto legible (nunca el código de emparejamiento).
 */
function ejecutarControl(comando: ArranqueGateway, tiempoMs: number): Promise<SalidaControl> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let hijo: ChildProcess;
    try {
      hijo = spawn(comando.comando, comando.argumentos, {
        cwd: comando.cwd,
        // Solo la lista blanca de la app más las variables del gateway: no hereda process.env.
        env: comando.entorno as typeof process.env,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch {
      resolve({ codigo: null, stdout: "", stderr: NO_EJECUTA_CONTROL });
      return;
    }
    hijo.stdout?.setEncoding("utf8");
    hijo.stderr?.setEncoding("utf8");
    hijo.stdout?.on("data", (trozo: string) => (stdout += trozo));
    hijo.stderr?.on("data", (trozo: string) => (stderr += trozo));
    // Solo se mata el propio script si se pasa del tiempo. El gateway que pudiera haber queda con su lock.
    const vigilancia = setTimeout(() => hijo.kill("SIGKILL"), tiempoMs);
    hijo.once("error", () => {
      clearTimeout(vigilancia);
      resolve({ codigo: null, stdout, stderr: NO_EJECUTA_CONTROL });
    });
    hijo.once("close", (codigo) => {
      clearTimeout(vigilancia);
      resolve({ codigo, stdout, stderr });
    });
  });
}

async function leerEstado(repoDir: string) {
  const salida = await ejecutarControl(
    construirComandoControl({ repoDir, subcomando: "status", entornoApp: process.env }),
    TIEMPO_STATUS_MS,
  );
  return interpretarEstado(salida.stdout);
}

/** Sí si hay un gateway vivo, sea de esta app o de una ejecución anterior (PID file del script). */
export async function gatewayVivoAhora(): Promise<boolean> {
  if (procesoEnMemoria() !== null) return true;
  const pid = await leerPidArchivo();
  return pid !== null && pidVivo(pid);
}

/** Estado necesario para decidir si se reutiliza o se arranca. Sin código: no se genera aquí. */
export async function estadoParaArranque(gatewayId: string, enLinea = false, forzar = false): Promise<DecisionArranque> {
  const proceso = procesoEnMemoria();
  return decidirArranque({
    gatewayId,
    enMemoria: proceso ? { pid: proceso.pid, gatewayId: proceso.gatewayId, iniciadoMs: proceso.iniciadoMs } : null,
    pidArchivo: await leerPidArchivo(),
    estaVivo: pidVivo,
    ahoraMs: Date.now(),
    enLinea,
    forzar,
  });
}

/** Sí si el gateway ya se emparejó alguna vez en esta carpeta de datos (puede arrancar sin código). */
export async function hayConfiguracionGuardada(dataDir: string): Promise<boolean> {
  try {
    await fs.access(path.join(dataDir, GATEWAY_CONFIG_FILE));
    return true;
  } catch {
    return false;
  }
}

/**
 * Parada ordenada del gateway de WhatsApp (botones "Reiniciar" y "Detener", lanzador de terminal y "Volver a
 * arrancar"). Va siempre por `gateway-control.sh stop`: el script manda SIGTERM y espera a que se suelte el lock.
 * Un gateway de este repo sin lock (lanzado antes del script) no lo para el script: se devuelve error con su pid y
 * la app no lo mata a mano. Si no hay gateway, responde ok con pid null.
 */
export async function pararGatewayOrdenado(
  repoDir: string,
  motivo: string,
  origen = "boton",
): Promise<{ ok: true; pid: number | null } | { ok: false; error: string }> {
  const salida = await ejecutarControl(
    construirComandoControl({ repoDir, subcomando: "stop", entornoApp: process.env }),
    TIEMPO_STOP_MS,
  );
  const parada = interpretarStop(salida, "");
  if (!parada.ok) return parada;

  const estado = await leerEstado(repoDir);
  if (estado.sinLock !== null) return { ok: false, error: textoGatewayLegado(estado.sinLock) };

  ref.__mcgGatewayProceso = null;
  process.stdout.write(`[gateway] Parada: pid ${parada.pid ?? "ninguno"}; script gateway-control.sh stop; origen ${origen}; motivo ${motivo}.\n`);
  return { ok: true, pid: parada.pid };
}

/**
 * Arranca el gateway con `gateway-control.sh start` (operador app-web). Si el script se niega porque ya hay un
 * gateway en marcha, la app lee `status` y sigue con ese gateway (ok). Si hay un proceso de este repo sin lock, o
 * el arranque falla, devuelve un error legible sin el código de emparejamiento.
 */
export async function lanzarGateway(input: {
  repoDir: string;
  appUrl: string;
  gatewayId: string;
  codigo: string;
}): Promise<{ ok: true; pid: number | null } | { ok: false; error: string }> {
  let arranque: ArranqueGateway;
  try {
    arranque = construirArranqueGateway({
      repoDir: input.repoDir,
      appUrl: input.appUrl,
      codigo: input.codigo,
      entornoApp: process.env,
      dataDir: process.env.MCG_GATEWAY_DATA_DIR?.trim() || undefined,
    });
  } catch (error) {
    // Configuración no válida (MCG_GATEWAY_PORT): no se arranca nada y el motivo no lleva secretos.
    return { ok: false, error: error instanceof Error ? error.message : "No se pudo preparar el arranque del gateway." };
  }
  const start = interpretarStart(await ejecutarControl(arranque, TIEMPO_START_MS), input.codigo);
  if (start.ok) {
    if (start.pid !== null) ref.__mcgGatewayProceso = { pid: start.pid, gatewayId: input.gatewayId, iniciadoMs: Date.now() };
    return { ok: true, pid: start.pid };
  }

  // El script no arrancó: puede ser que ya haya un gateway en marcha (no es un error). Se lee el estado.
  const estado = await leerEstado(input.repoDir);
  if (estado.enMarcha) {
    if (estado.pid !== null) {
      const previo = ref.__mcgGatewayProceso ?? null;
      ref.__mcgGatewayProceso = previo?.pid === estado.pid ? previo : { pid: estado.pid, gatewayId: input.gatewayId };
    }
    return { ok: true, pid: estado.pid };
  }
  if (estado.sinLock !== null) return { ok: false, error: textoGatewayLegado(estado.sinLock) };
  return { ok: false, error: start.error };
}
