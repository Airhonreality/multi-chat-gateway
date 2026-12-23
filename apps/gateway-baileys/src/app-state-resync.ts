/**
 * Resincronización del estado de la app de WhatsApp al conectar, para que los fijados lleguen a la base.
 *
 * Por qué: el fijado de un chat (pin_v1) vive en la colección `regular_low` del app state. Baileys solo lo emite como
 * `chats.update` cuando procesa un parche nuevo de esa colección. Al reconectar, WhatsApp no reenvía un parche que el
 * gateway ya recibió (antes del arreglo H5 no se guardaba), así que el fijado se pierde para siempre. Reiniciar la versión
 * de la colección fuerza una instantánea completa en la siguiente sincronización.
 *
 * Por qué `isInitialSync = false`: con `true`, Baileys adjunta a cada `chats.update` de fijado una condición que solo se
 * cumple si el chat está en el lote de historial actual. Con `false` el fijado se emite sin condición.
 *
 * Verificado en node_modules/@whiskeysockets/baileys 7.1.1: Socket/chats.js (resyncAppState, syncAppStateCollection,
 * return_snapshot cuando la versión es 0), Utils/chat-utils.js (pin_v1 en regular_low; getChatUpdateConditional).
 */

/** Colección donde WhatsApp guarda los fijados (pin_v1). */
export const COLECCION_FIJADOS = "regular_low" as const;
/** Intentos totales (el primero incluido) antes de dejar de reintentar en esta conexión. */
export const INTENTOS_RESYNC_MAX = 5;
/** Espera del primer reintento; se duplica en cada intento hasta el tope. */
export const ESPERA_BASE_RESYNC_MS = 5_000;
const ESPERA_MAX_RESYNC_MS = 60_000;

export interface RegistroResync {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
}

export interface DependenciasResync {
  /** Borra la versión guardada de la colección: la siguiente sincronización pide la instantánea completa. */
  reiniciarVersion: (coleccion: string) => Promise<void>;
  /** `resyncAppState` del socket de Baileys. */
  resincronizar: (colecciones: string[], isInitialSync: boolean) => Promise<void>;
  log: RegistroResync;
  programar?: (fn: () => void, ms: number) => unknown;
  cancelar?: (handle: unknown) => void;
}

/**
 * Pide la resincronización de los fijados una vez por conexión. Un fallo se registra con su motivo y se reintenta con
 * espera creciente; no lanza, así que nunca tumba el gateway. `cancelar` (al cerrarse el socket) corta los reintentos.
 */
export class ResincronizacionFijados {
  private intentos = 0;
  private iniciado = false;
  private parado = false;
  private timer: unknown = null;

  constructor(private readonly deps: DependenciasResync) {}

  iniciar(): void {
    if (this.iniciado || this.parado) return;
    this.iniciado = true;
    void this.intentar();
  }

  cancelar(): void {
    this.parado = true;
    if (this.timer !== null) {
      (this.deps.cancelar ?? clearTimeout)(this.timer as ReturnType<typeof setTimeout>);
      this.timer = null;
    }
  }

  private async intentar(): Promise<void> {
    if (this.parado) return;
    this.intentos += 1;
    try {
      await this.deps.reiniciarVersion(COLECCION_FIJADOS);
      await this.deps.resincronizar([COLECCION_FIJADOS], false);
      if (!this.parado) this.deps.log.info({ coleccion: COLECCION_FIJADOS, intento: this.intentos }, "gateway.fijados.resync_ok");
    } catch (error) {
      if (this.parado) return;
      const motivo = error instanceof Error ? error.message : String(error);
      if (this.intentos >= INTENTOS_RESYNC_MAX) {
        this.deps.log.warn({ motivo, intentos: this.intentos }, "gateway.fijados.resync_agotado");
        return;
      }
      const esperaMs = Math.min(ESPERA_BASE_RESYNC_MS * 2 ** (this.intentos - 1), ESPERA_MAX_RESYNC_MS);
      this.deps.log.warn({ motivo, intento: this.intentos, esperaMs }, "gateway.fijados.resync_fallo");
      const programar = this.deps.programar ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
      this.timer = programar(() => {
        this.timer = null;
        void this.intentar();
      }, esperaMs);
    }
  }
}
