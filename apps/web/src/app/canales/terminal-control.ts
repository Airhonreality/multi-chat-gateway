/*
 * Lógica pura de la herramienta de terminal "reiniciar-whatsapp.sh" (sin disco ni procesos). El script tsx de
 * scripts/launcher/ hace la E/S y llama a las mismas funciones que los botones de Canales; aquí solo están el
 * parseo de subcomandos, la línea de registro con origen "terminal" y la lectura del último latido del gateway.
 */

export const SUBCOMANDOS = ["reiniciar", "detener", "estado"] as const;
export type Subcomando = (typeof SUBCOMANDOS)[number];

/** Origen que se escribe en app.log y en la marca de parada manual cuando el control sale de la terminal. */
export const ORIGEN_TERMINAL = "terminal";

/** Un latido más antiguo que esto cuenta el gateway como no conectado (mismo criterio que la web). */
export const LATIDO_FRESCO_MS = 5 * 60 * 1000;

export type ResultadoSubcomando = { ok: true; subcomando: Subcomando } | { ok: false; error: string };

/**
 * Acepta exactamente un argumento y que sea un subcomando conocido. Cualquier otro argumento (ruta, host,
 * opción extra) se rechaza: la herramienta no recibe datos del usuario más allá de la palabra de acción.
 */
export function parsearSubcomando(args: readonly string[]): ResultadoSubcomando {
  if (args.length === 0) return { ok: false, error: "falta el subcomando (usa reiniciar, detener o estado)." };
  if (args.length > 1) return { ok: false, error: "demasiados argumentos: la herramienta solo acepta un subcomando." };
  const [valor] = args;
  if ((SUBCOMANDOS as readonly string[]).includes(valor)) return { ok: true, subcomando: valor as Subcomando };
  return { ok: false, error: `subcomando no reconocido: ${valor} (usa reiniciar, detener o estado).` };
}

/** Línea de app.log: "[gateway] <fecha> origen terminal; usuario <u>; accion <a>; <detalle>". */
export function lineaRegistroTerminal(input: { fecha: string; usuario: string; accion: Subcomando; detalle: string }): string {
  const usuario = input.usuario.trim() || "desconocido";
  return `[gateway] ${input.fecha} origen ${ORIGEN_TERMINAL}; usuario ${usuario}; accion ${input.accion}; ${input.detalle}`;
}

export interface UltimoLatido {
  connected: boolean;
  /** Momento del latido (ms desde epoch), tomado del campo "time" del registro del gateway. */
  tiempoMs: number;
}

/**
 * Busca en el texto del log (app.log) el último "gateway.heartbeat_state" y devuelve si el gateway estaba
 * conectado. Las líneas llevan el prefijo "[gateway] " y el cuerpo JSON del logger del gateway. Lo que no se
 * pueda leer se ignora: si no hay ningún latido, devuelve null.
 */
export function ultimoLatido(textoLog: string): UltimoLatido | null {
  const lineas = textoLog.split("\n");
  for (let i = lineas.length - 1; i >= 0; i--) {
    const linea = lineas[i];
    if (!linea.includes('"gateway.heartbeat_state"')) continue;
    const inicio = linea.indexOf("{");
    if (inicio < 0) continue;
    try {
      const registro = JSON.parse(linea.slice(inicio)) as { connected?: unknown; time?: unknown; msg?: unknown };
      if (registro.msg !== "gateway.heartbeat_state" || typeof registro.connected !== "boolean") continue;
      if (typeof registro.time !== "number" || !Number.isFinite(registro.time)) continue;
      return { connected: registro.connected, tiempoMs: registro.time };
    } catch {
      // línea cortada (p. ej. al principio del fragmento leído): se busca la anterior
    }
  }
  return null;
}

export interface DatosEstado {
  /** PID del gateway vivo, o null si no hay gateway en marcha. */
  pid: number | null;
  latido: UltimoLatido | null;
  /** Sí si existe la marca de parada manual. */
  paradaManual: boolean;
  ahoraMs: number;
}

/** Sí si el último latido es reciente y dice "conectado". */
export function gatewayConectado(latido: UltimoLatido | null, ahoraMs: number): boolean {
  if (latido === null || !latido.connected) return false;
  return ahoraMs - latido.tiempoMs <= LATIDO_FRESCO_MS;
}

/** Líneas que muestra "estado". Sin secretos: solo pid, conexión, último latido y marca. */
export function formatearEstado(datos: DatosEstado): string[] {
  const conectado = gatewayConectado(datos.latido, datos.ahoraMs);
  const latido =
    datos.latido === null
      ? "sin registros en app.log"
      : `${new Date(datos.latido.tiempoMs).toISOString()} (connected: ${datos.latido.connected})`;
  return [
    `Gateway de WhatsApp: ${datos.pid !== null ? `en marcha, pid ${datos.pid}` : "no está en marcha"}`,
    `Conectado a WhatsApp: ${conectado ? "sí" : "no"}`,
    `Último latido: ${latido}`,
    `Parada manual marcada: ${datos.paradaManual ? "sí (no se arranca sola al abrir Canales)" : "no"}`,
  ];
}
