import { HISTORY_CHAT_PINS_MAX } from "@agency/contracts";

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
 * Reconciliación (R3): una instantánea completa también trae los fijados vigentes, así que un fijado guardado que no está
 * en ella se ha desfijado en WhatsApp mientras el gateway estaba desconectado (ese desfijado no llega como evento). El
 * gateway envía al núcleo la lista completa de fijados vista durante el intento, pero solo si:
 *   - la instantánea se aplicó: tras resincronizar, la versión guardada de la colección es mayor que 0 (con la versión
 *     reiniciada, una instantánea que falla deja la versión en 0);
 *   - Baileys ha liberado los eventos del intento (su buffer), para que ningún fijado quede fuera de la lista.
 * Un intento incompleto, con error o cancelado no envía nada, y un fallo del envío reintenta el intento entero.
 *
 * Verificado en node_modules/@whiskeysockets/baileys 7.3.0 (apps/gateway-baileys): Socket/chats.js (resyncAppState,
 * syncAppStateCollection, return_snapshot cuando la versión es 0; el resultado de syncAppStateCollection no se propaga,
 * por eso se comprueba la versión guardada), Utils/app-state.js (la instantánea reconstruye el estado desde sus registros:
 * lo que no aparece no está fijado), Utils/chat-utils.js (pin_v1 en regular_low; getChatUpdateConditional), Utils/event-buffer.js
 * (los eventos del intento se liberan en flush, con isBuffering()).
 */

/** Colección donde WhatsApp guarda los fijados (pin_v1). */
export const COLECCION_FIJADOS = "regular_low" as const;
/** Intentos totales (el primero incluido) antes de dejar de reintentar en esta conexión. */
export const INTENTOS_RESYNC_MAX = 5;
/** Espera del primer reintento; se duplica en cada intento hasta el tope. */
export const ESPERA_BASE_RESYNC_MS = 5_000;
const ESPERA_MAX_RESYNC_MS = 60_000;

/**
 * Forma mínima de un chat de Baileys en `chats.upsert` / `chats.update`: lo que importa al fijado. Los demás campos
 * (p. ej. `archived`) no cambian el fijado y se ignoran.
 */
export interface ChatFijadoBaileys {
  id?: unknown;
  pinned?: unknown;
  archived?: unknown;
}

/**
 * Recoge el último estado de fijado de cada chat que llega mientras está iniciado. Un chat fijado es el que tiene `pinned`
 * con valor (la marca de fijado); `null` o 0 es desfijado; un evento sin `pinned` no cambia nada.
 */
export class RecolectorFijados {
  private activo = false;
  private readonly fijado = new Map<string, boolean>();

  iniciar(): void {
    this.activo = true;
    this.fijado.clear();
  }

  observar(chats: readonly ChatFijadoBaileys[]): void {
    if (!this.activo) return;
    for (const chat of chats) {
      if (typeof chat.id !== "string" || chat.id.length === 0 || chat.pinned === undefined) continue;
      this.fijado.set(chat.id, chat.pinned !== null && chat.pinned !== 0);
    }
  }

  /** Deja de recoger y devuelve los chats fijados, en el orden en que llegaron. Idempotente. */
  terminar(): string[] {
    this.activo = false;
    const fijados = [...this.fijado].filter(([, esFijado]) => esFijado).map(([id]) => id);
    this.fijado.clear();
    return fijados;
  }
}

/**
 * Espera a que Baileys libere sus eventos bufferizados (`ev.isBuffering()` pasa a false). Los eventos de la resincronización
 * se emiten al liberarse, después de que `resyncAppState` resuelva. Rechaza si no se libera en `maxMs`.
 */
export async function esperarFinDeBuffer(
  ev: { isBuffering(): boolean },
  opciones: { intervaloMs?: number; maxMs?: number } = {},
): Promise<void> {
  const intervaloMs = opciones.intervaloMs ?? 25;
  const maxMs = opciones.maxMs ?? 10_000;
  let transcurrido = 0;
  while (ev.isBuffering()) {
    if (transcurrido >= maxMs) throw new Error("el buffer de eventos no se liberó a tiempo");
    await new Promise<void>((resolver) => setTimeout(resolver, intervaloMs));
    transcurrido += intervaloMs;
  }
}

export interface RegistroResync {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
}

export interface DependenciasResync {
  /** Borra la versión guardada de la colección: la siguiente sincronización pide la instantánea completa. */
  reiniciarVersion: (coleccion: string) => Promise<void>;
  /** `resyncAppState` del socket de Baileys. */
  resincronizar: (colecciones: string[], isInitialSync: boolean) => Promise<void>;
  /** Versión guardada de la colección (0 si no hay ninguna: la instantánea no se aplicó). */
  versionGuardada: (coleccion: string) => Promise<number>;
  /** Espera a que Baileys libere los eventos del intento (ver `esperarFinDeBuffer`). */
  esperarVaciado: () => Promise<void>;
  /** Recoge los fijados que llegan durante el intento. */
  recolector: RecolectorFijados;
  /** Envía al núcleo la lista completa de fijados. Si lanza, el intento entero se reintenta. */
  enviarFijados: (chatJids: string[]) => Promise<void>;
  /**
   * Antes de enviar los fijados de una instantánea completa: identidades LID de los contactos con conversación (sesión 3).
   * Va antes para que el núcleo conozca el @lid de un chat cuando recibe la lista (un @lid sin identidad no se puede
   * reconocer, y el núcleo no desfija ante una entrada sin resolver). Un fallo se registra y no impide enviar los fijados
   * ni reintenta la resincronización.
   */
  identidadesLid?: () => Promise<void>;
  log: RegistroResync;
  programar?: (fn: () => void, ms: number) => unknown;
  cancelar?: (handle: unknown) => void;
}

/**
 * Pide la resincronización de los fijados una vez por conexión y, si la instantánea fue completa, envía la lista de fijados
 * al núcleo. Un fallo se registra con su motivo y se reintenta con espera creciente; no lanza, así que nunca tumba el
 * gateway. `cancelar` (al cerrarse el socket) corta los reintentos y evita enviar una lista a medias.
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
      const { completa, fijados } = await this.sincronizarYRecoger();
      if (this.parado) return;
      if (!completa) throw new Error("instantanea_incompleta");
      if (fijados.length > HISTORY_CHAT_PINS_MAX) throw new Error("demasiados fijados para una instantánea");
      await this.ejecutarIdentidadesLid();
      if (this.parado) return;
      await this.deps.enviarFijados(fijados);
      if (!this.parado) {
        this.deps.log.info({ coleccion: COLECCION_FIJADOS, intento: this.intentos, fijados: fijados.length }, "gateway.fijados.resync_ok");
      }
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

  /** Ejecuta el hook de identidades LID: su fallo no repite la resincronización ni impide el envío de fijados. */
  private async ejecutarIdentidadesLid(): Promise<void> {
    if (!this.deps.identidadesLid) return;
    try {
      await this.deps.identidadesLid();
    } catch (error) {
      const motivo = error instanceof Error ? error.message : String(error);
      this.deps.log.warn({ motivo }, "gateway.identidades_lid.fallo");
    }
  }

  /** Resincroniza la colección y devuelve si la instantánea se aplicó y los fijados vistos. Siempre deja de recoger. */
  private async sincronizarYRecoger(): Promise<{ completa: boolean; fijados: string[] }> {
    const { recolector } = this.deps;
    recolector.iniciar();
    try {
      await this.deps.resincronizar([COLECCION_FIJADOS], false);
      await this.deps.esperarVaciado();
      const version = await this.deps.versionGuardada(COLECCION_FIJADOS);
      return { completa: version > 0, fijados: recolector.terminar() };
    } finally {
      recolector.terminar();
    }
  }
}
