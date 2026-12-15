/*
 * Control del gateway de WhatsApp desde la terminal (lo llama reiniciar-whatsapp.sh con pnpm exec tsx desde
 * apps/web). Usa las mismas funciones que los botones de Canales (gateway-control, gateway-proceso,
 * parada-manual) y NO pasa por la web ni por el control de administrador HTTP.
 *
 * Entrada: un único subcomando (reiniciar | detener | estado). Entorno del lanzador: MCG_REPO_DIR, MCG_STATE_DIR,
 * APP_URL (siempre localhost) y, opcional, MCG_GATEWAY_DATA_DIR. Nunca lee rutas ni servidores de los argumentos.
 * El gatewayId no se lee de la base: PGlite no admite dos procesos sobre la misma carpeta mientras la app corre.
 * Ese id solo identifica el arranque dentro de la app y el gateway no lo usa, así que va un valor fijo.
 */
import { existsSync, promises as fs } from "node:fs";
import * as os from "node:os";
import type { FileHandle } from "node:fs/promises";
import * as path from "node:path";
import { formatearEstado, lineaRegistroTerminal, ORIGEN_TERMINAL, parsearSubcomando, ultimoLatido } from "../../apps/web/src/app/canales/terminal-control";
import { detenerWhatsApp, reiniciarWhatsApp, textoNoSePudo, type DepsControlGateway, type ResultadoControl } from "../../apps/web/src/app/canales/gateway-control";
import { hayConfiguracionGuardada, lanzarGateway, pararGatewayOrdenado } from "../../apps/web/src/app/canales/gateway-proceso";
import { borrarMarcaParadaManual, escribirMarcaParadaManual, hayParadaManualSync } from "../../apps/web/src/app/canales/parada-manual";
import { dataDirDeGateway, GATEWAY_PID_FILE } from "../../apps/web/src/app/canales/gateway-arranque";

const GATEWAY_ID_TERMINAL = "terminal";
/** Cuánto del final de app.log se lee para encontrar el último latido (basta para miles de líneas). */
const BYTES_LEER_LOG = 512 * 1024;

function salir(codigo: number, mensaje?: string): never {
  if (mensaje) process.stderr.write(`${mensaje}\n`);
  process.exit(codigo);
}

/** Lee el entorno del lanzador y comprueba que apunta a este equipo (localhost) y a una ruta absoluta. */
function entornoDelLanzador(): { repoDir: string; stateDir: string; appUrl: string; dataDir: string } {
  const repoDir = process.env.MCG_REPO_DIR?.trim() ?? "";
  const stateDir = process.env.MCG_STATE_DIR?.trim() ?? "";
  const appUrl = (process.env.APP_URL?.trim() ?? "").replace(/\/$/, "");
  if (!repoDir.startsWith("/")) salir(1, "ERROR: falta MCG_REPO_DIR (ruta absoluta del repositorio).");
  if (!stateDir.startsWith("/")) salir(1, "ERROR: falta MCG_STATE_DIR (carpeta de estado del lanzador).");
  let url: URL;
  try {
    url = new URL(appUrl);
  } catch {
    salir(1, "ERROR: APP_URL no es una dirección válida.");
  }
  if (url.protocol !== "http:" || (url.hostname !== "localhost" && url.hostname !== "127.0.0.1")) {
    salir(1, "ERROR: esta herramienta solo controla el gateway de este equipo (localhost).");
  }
  const dataDir = dataDirDeGateway(repoDir, process.env.MCG_GATEWAY_DATA_DIR?.trim() || undefined);
  return { repoDir, stateDir, appUrl, dataDir };
}

function pidVivo(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as { code?: string }).code === "EPERM";
  }
}

async function pidDelGateway(stateDir: string): Promise<number | null> {
  try {
    const pid = Number((await fs.readFile(path.join(stateDir, GATEWAY_PID_FILE), "utf8")).trim());
    return Number.isInteger(pid) && pid > 0 && pidVivo(pid) ? pid : null;
  } catch {
    return null;
  }
}

/** Últimos bytes de app.log (lo que escribe la app y el gateway). Si no existe, cadena vacía. */
async function colaDelLog(logFile: string): Promise<string> {
  let fh: FileHandle | null = null;
  try {
    fh = await fs.open(logFile, "r");
    const { size } = await fh.stat();
    const inicio = Math.max(0, size - BYTES_LEER_LOG);
    const buf = Buffer.alloc(size - inicio);
    await fh.read(buf, 0, buf.length, inicio);
    return buf.toString("utf8");
  } catch {
    return "";
  } finally {
    await fh?.close();
  }
}

/** Añade una línea a app.log con origen terminal y el usuario del sistema. Nunca incluye código ni claves. */
async function registrar(logFile: string, accion: "reiniciar" | "detener" | "estado", detalle: string): Promise<void> {
  const usuario = os.userInfo().username || process.env.USER || "";
  const linea = lineaRegistroTerminal({ fecha: new Date().toISOString(), usuario, accion, detalle });
  await fs.appendFile(logFile, `${linea}\n`, { mode: 0o600 });
}

async function estado(stateDir: string, logFile: string): Promise<void> {
  const ahoraMs = Date.now();
  const latido = ultimoLatido(await colaDelLog(logFile));
  const lineas = formatearEstado({
    pid: await pidDelGateway(stateDir),
    latido,
    paradaManual: hayParadaManualSync(stateDir),
    ahoraMs,
  });
  process.stdout.write(`${lineas.join("\n")}\n`);
}

async function controlar(accion: "reiniciar" | "detener", env: ReturnType<typeof entornoDelLanzador>, logFile: string): Promise<ResultadoControl> {
  const { repoDir, stateDir, appUrl, dataDir } = env;
  const deps: DepsControlGateway = {
    hayGateway: async () => (await hayConfiguracionGuardada(dataDir)) || existsSync(path.join(stateDir, GATEWAY_PID_FILE)),
    hayConfiguracionGuardada: () => hayConfiguracionGuardada(dataDir),
    parar: async (motivo) => {
      const parada = await pararGatewayOrdenado(motivo, ORIGEN_TERMINAL);
      if (!parada.ok) return { ok: false, error: parada.error };
      await registrar(logFile, accion, parada.pid === null ? "no había gateway en marcha" : `pid ${parada.pid}; señal SIGTERM; parada ordenada`);
      return { ok: true };
    },
    escribirMarca: (motivo) => escribirMarcaParadaManual(stateDir, { fecha: new Date().toISOString(), origen: ORIGEN_TERMINAL, motivo }),
    borrarMarca: () => borrarMarcaParadaManual(stateDir),
    arrancar: async () => {
      // La salida del gateway va al mismo app.log que la de la app, porque este script termina enseguida.
      const arranque = await lanzarGateway({ repoDir, appUrl, gatewayId: GATEWAY_ID_TERMINAL, codigo: "", salidaArchivo: logFile });
      if (arranque.ok) await registrar(logFile, accion, `arranque con sesión guardada; pid ${arranque.pid}`);
      return arranque.ok ? { ok: true } : { ok: false, error: arranque.error };
    },
  };
  return accion === "reiniciar" ? reiniciarWhatsApp(deps) : detenerWhatsApp(deps);
}

async function main(): Promise<void> {
  const parseo = parsearSubcomando(process.argv.slice(2));
  if (!parseo.ok) salir(2, `ERROR: ${parseo.error}`);
  const env = entornoDelLanzador();
  const logFile = path.join(env.stateDir, "app.log");

  if (parseo.subcomando === "estado") {
    await estado(env.stateDir, logFile);
    return;
  }

  const accion = parseo.subcomando;
  await registrar(logFile, accion, "pedido desde la terminal");
  const resultado = await controlar(accion, env, logFile);
  if (!resultado.ok) {
    await registrar(logFile, accion, `resultado: error: ${resultado.error}`);
    salir(1, textoNoSePudo(resultado.error));
  }
  await registrar(logFile, accion, "resultado: ok");
  process.stdout.write(accion === "reiniciar" ? "WhatsApp reiniciado con la sesión guardada.\n" : "WhatsApp detenido. No se arrancará solo hasta que pulses «Conectar WhatsApp» o reinicies desde la terminal.\n");
}

main().catch((error: unknown) => {
  const mensaje = error instanceof Error ? error.message : String(error);
  salir(1, `ERROR: ${mensaje}`);
});
