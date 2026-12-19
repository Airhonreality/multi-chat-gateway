/*
 * Botones "Reiniciar WhatsApp" y "Detener WhatsApp" (lógica pura, sin Next ni procesos). Las acciones de
 * actions.ts le pasan las dependencias reales (gateway-proceso.ts, parada-manual.ts, lanzador); aquí solo
 * se decide el orden y el motivo de cada error. Así se prueba sin arrancar nada.
 *
 * Orden de "Reiniciar": comprobar sesión guardada -> parar ordenado (SIGTERM, espera) -> quitar marca de
 * parada manual -> arrancar con la sesión guardada (sin código ni QR). Si la parada falla, no se arranca.
 * Orden de "Detener": escribir la marca de parada manual -> parar ordenado. Si la parada falla, se quita la
 * marca: el gateway sigue en marcha y la pantalla no debe fingir lo contrario.
 */

export interface DepsControlGateway {
  /** Sí si hay un canal y un gateway en la organización. */
  hayGateway(): Promise<boolean>;
  /** Sí si hay configuración guardada (se puede volver a conectar sin QR). */
  hayConfiguracionGuardada(): Promise<boolean>;
  /** Para el gateway de forma ordenada. Devuelve error legible si no pudo. */
  parar(motivo: string): Promise<{ ok: true } | { ok: false; error: string }>;
  /** Escribe la marca de parada manual (origen "boton"). */
  escribirMarca(motivo: string): Promise<void>;
  /** Borra la marca de parada manual. */
  borrarMarca(): Promise<void>;
  /** Arranca el gateway con la sesión guardada, sin código. */
  arrancar(): Promise<{ ok: true } | { ok: false; error: string }>;
}

export type ResultadoControl = { ok: true; accion: "reiniciar" | "detener" } | { ok: false; accion: "reiniciar" | "detener"; error: string };

export const MOTIVO_REINICIO = "reiniciar WhatsApp desde la pantalla de Canales";
export const MOTIVO_DETENCION = "detener WhatsApp desde la pantalla de Canales";

export const ERROR_SIN_GATEWAY = "todavía no hay WhatsApp conectado en esta cuenta.";
export const ERROR_SIN_SESION = "no hay sesión guardada. Pulsa «Conectar WhatsApp» y escanea el código QR.";

export async function reiniciarWhatsApp(deps: DepsControlGateway): Promise<ResultadoControl> {
  const accion = "reiniciar" as const;
  if (!(await deps.hayGateway())) return { ok: false, accion, error: ERROR_SIN_GATEWAY };
  if (!(await deps.hayConfiguracionGuardada())) return { ok: false, accion, error: ERROR_SIN_SESION };

  const parada = await deps.parar(MOTIVO_REINICIO);
  if (!parada.ok) return { ok: false, accion, error: parada.error };

  // Reiniciar es una orden explícita: si había marca de parada manual, la quita antes de arrancar.
  await deps.borrarMarca();
  const arranque = await deps.arrancar();
  if (!arranque.ok) return { ok: false, accion, error: arranque.error };
  return { ok: true, accion };
}

export async function detenerWhatsApp(deps: DepsControlGateway): Promise<ResultadoControl> {
  const accion = "detener" as const;
  if (!(await deps.hayGateway())) return { ok: false, accion, error: ERROR_SIN_GATEWAY };

  // Primero la marca: así el arranque automático de /canales no puede volver a arrancarlo durante la parada.
  await deps.escribirMarca(MOTIVO_DETENCION);
  const parada = await deps.parar(MOTIVO_DETENCION);
  if (!parada.ok) {
    await deps.borrarMarca();
    return { ok: false, accion, error: parada.error };
  }
  return { ok: true, accion };
}

/** Texto de error para la pantalla: "No se pudo: <motivo>". */
export function textoNoSePudo(error: string): string {
  return `No se pudo: ${error}`;
}
