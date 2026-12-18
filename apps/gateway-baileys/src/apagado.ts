/**
 * Apagado ordenado del gateway (src/index.ts). Orden fijo: parar historial, parar cliente, cerrar la captura (con su
 * checkpoint), cerrar el almacén y cerrar el servidor.
 *
 * - Cada paso corre aislado: si lanza, o no termina en `limitePasoMs`, se registra y se pasa al siguiente. Así un
 *   `client.stop` roto no impide el checkpoint de la captura ni el cierre del servidor.
 * - El servidor se cierra cortando sus conexiones HTTP: las keep-alive ociosas y las que siguen en curso. Sin ese
 *   corte, `server.close` espera a que las conexiones terminen y el proceso no sale.
 * - Un temporizador de salida forzada (`limiteTotalMs`) termina el proceso si algo se cuelga. Es el último recurso:
 *   cada paso ya tiene su límite, así que la captura se cierra antes de que llegue.
 * - Una segunda señal no repite el apagado: devuelve el mismo resultado.
 */

export interface PasoApagado {
  nombre: string;
  ejecutar: () => unknown;
}

export interface ServidorCerrable {
  close(callback?: (error?: Error) => void): unknown;
  closeAllConnections?(): void;
}

export interface LoggerApagado {
  info(obj: object, msg?: string): void;
  error(obj: object, msg?: string): void;
}

export interface OpcionesApagado {
  /** Pasos en orden, antes de cerrar el servidor. */
  pasos: PasoApagado[];
  servidor: ServidorCerrable;
  logger: LoggerApagado;
  /** Termina el proceso. En producción, `process.exit`. */
  salir: (codigo: number) => void;
  /** Límite por paso, en ms. Por defecto 2,5 s. */
  limitePasoMs?: number;
  /** Límite del apagado entero antes de salida forzada, en ms. Por defecto 8 s. */
  limiteTotalMs?: number;
}

const LIMITE_PASO_MS_DEFAULT = 2_500;
const LIMITE_TOTAL_MS_DEFAULT = 8_000;

export function crearApagado(opciones: OpcionesApagado): (signal: string) => Promise<void> {
  let enCurso: Promise<void> | null = null;
  return (signal) => {
    enCurso ??= ejecutarApagado(opciones, signal);
    return enCurso;
  };
}

async function ejecutarApagado(opciones: OpcionesApagado, signal: string): Promise<void> {
  const { logger } = opciones;
  const limitePaso = opciones.limitePasoMs ?? LIMITE_PASO_MS_DEFAULT;
  const limiteTotal = opciones.limiteTotalMs ?? LIMITE_TOTAL_MS_DEFAULT;
  let salido = false;
  const salirUnaVez = (codigo: number): void => {
    if (salido) return;
    salido = true;
    opciones.salir(codigo);
  };

  // Diagnóstico (D08): quién pide el parado. ppid = proceso que lanzó al gateway o que le envió la señal.
  logger.info({ signal, ppid: process.ppid }, "gateway.shutdown_requested");
  const temporizador = setTimeout(() => {
    logger.error({ limiteTotalMs: limiteTotal }, "gateway.shutdown_forced");
    salirUnaVez(0);
  }, limiteTotal);
  try {
    for (const paso of opciones.pasos) {
      await ejecutarPaso(paso, limitePaso, logger);
    }
    await cerrarServidor(opciones.servidor, limitePaso, logger);
    logger.info({}, "gateway.shutdown_done");
  } finally {
    clearTimeout(temporizador);
  }
  salirUnaVez(0);
}

async function ejecutarPaso(paso: PasoApagado, limiteMs: number, logger: LoggerApagado): Promise<void> {
  try {
    await conLimite(() => paso.ejecutar(), limiteMs, paso.nombre);
  } catch (error) {
    logger.error({ paso: paso.nombre, error: String(error) }, "gateway.shutdown_step_failed");
  }
}

/** Cierra el servidor y corta sus conexiones. `close` no termina hasta que no quede ninguna abierta. */
async function cerrarServidor(servidor: ServidorCerrable, limiteMs: number, logger: LoggerApagado): Promise<void> {
  try {
    await conLimite(
      () =>
        new Promise<void>((resolve, reject) => {
          servidor.close((error) => (error === undefined ? resolve() : reject(error)));
          servidor.closeAllConnections?.();
        }),
      limiteMs,
      "servidor",
    );
  } catch (error) {
    logger.error({ paso: "servidor", error: String(error) }, "gateway.shutdown_step_failed");
  }
}

/** Ejecuta `operacion` y la corta si no termina en `limiteMs`. Un throw síncrono también queda como rechazo. */
async function conLimite<T>(operacion: () => T | PromiseLike<T>, limiteMs: number, nombre: string): Promise<T> {
  let temporizador: ReturnType<typeof setTimeout> | undefined;
  const limite = new Promise<never>((_, reject) => {
    temporizador = setTimeout(() => reject(new Error(`paso agotado tras ${limiteMs} ms: ${nombre}`)), limiteMs);
  });
  try {
    return await Promise.race([Promise.resolve().then(operacion), limite]);
  } finally {
    clearTimeout(temporizador);
  }
}
