/**
 * Resincronización acotada tras un apagón del gateway (U4, D115).
 *
 * Mientras el gateway estuvo parado, WhatsApp pudo entregar mensajes que la captura no vio. Al arrancar, cada chat del
 * gateway se cierra contra la base por dos anclas:
 *
 *   - Ancla inferior (base): el último mensaje del chat en la base con provider_message_id no nulo (lectura de solo
 *     lectura por GET /api/gateway/history/anclas). Es lo último que la base ya tiene.
 *   - Ancla superior (gateway): el mensaje recibido más antiguo del chat desde la reconexión (observarRecibido). Es el
 *     primer mensaje que la captura vio tras el apagón.
 *
 * Entre las dos hay un hueco. Se recorre hacia atrás desde la ancla superior con fetchOlder (bloques de `tamanoPagina`,
 * respuesta ON_DEMAND emparejada por sessionId) hasta encontrar la ancla inferior. Cada mensaje recuperado entra por la
 * ingesta normal del servicio (ingerir), así que no hay escrituras nuevas en la base.
 *
 * Límites (cerrados por el director): profundidad máxima de `profundidadMaxima` páginas por chat, presupuesto global de
 * `presupuestoMs` por recuperación, `timeoutPaginaMs` por página y `concurrencia` chats a la vez.
 *
 * Motivos de un chat no recuperable (lista cerrada, MOTIVOS_RECUPERACION):
 *   sin_ancla_superior          el chat tuvo tráfico tras reconectar, pero su ancla superior está incompleta (no se arma).
 *                               Un chat sin tráfico no recibe este motivo: conserva su estado (D120).
 *   ancla_inferior_no_encontrada la respuesta vacía, sin la ancla inferior o más allá de su marca.
 *   tope_profundidad            se agotaron las páginas sin llegar a la ancla inferior.
 *   tope_tiempo                 se agotó el presupuesto global.
 *   sin_bloque_on_demand        la página no llegó a tiempo o no se emparejó con su petición.
 *   hora_invalida               la página no tiene marcas válidas, o el chat tiene mensajes en cuarentena de hora (D71).
 *
 * Una interrupción de la conexión (socket cerrado, pausa por límite de WhatsApp) no marca motivo alguno: la recuperación
 * queda "interrumpida" y se reanuda al reconectar, sin gastar intentos.
 */
import type { WAMessage, WAMessageKey } from "@whiskeysockets/baileys";
import type { HistoryAnchor } from "@agency/contracts";
import type { Logger } from "pino";
import { InfraError } from "../protocol";
import { emparejarPeticiones, type BloqueOnDemand } from "./emparejamiento";
import { messageSeconds } from "./mapper";
import type { ChatRow } from "./store";
import { maskJid } from "./identity";
import { estadoPorCompletitud, hayHuecoDetectado, tieneTrafico, type MotivoRecuperacion } from "./completitud";
import { MOTIVO_HUECO_SIN_RECUPERAR } from "./huecos";

export { MOTIVOS_RECUPERACION, type MotivoRecuperacion } from "./completitud";

/** Clave de la meta donde vive el estado de la recuperación (persiste entre reinicios). */
export const CLAVE_ESTADO_RECUPERACION = "recuperacion_apagon";

export interface OpcionesRecuperacion {
  /** Mensajes por página (el mismo tamaño de bloque del backfill). */
  tamanoPagina: number;
  /** Páginas máximas por chat (4 por defecto: 200 mensajes hacia atrás). */
  profundidadMaxima: number;
  /** Presupuesto global de una recuperación, en ms (4 min por defecto). */
  presupuestoMs: number;
  /** Tiempo máximo de espera de la respuesta de una página, en ms (30 s por defecto). */
  timeoutPaginaMs: number;
  /** Chats recuperados a la vez (4 por defecto). */
  concurrencia: number;
  /** Ventana de captura tras reconectar, antes de correr la recuperación, en ms (60 s por defecto). */
  esperaCapturaMs: number;
  /** Retardo antes de reanudar una recuperación interrumpida, en ms. */
  retardoReanudarMs: number;
}

/**
 * Desconexión mayor que esta ventana (ms) arma una recuperación nueva en la reconexión (D116). Una desconexión más corta no
 * arma nada: el hueco es pequeño y la captura en vivo lo cubre. Es decisión del director; no es una opción de despliegue.
 */
export const VENTANA_RECONEXION_MS = 60_000;

export const OPCIONES_RECUPERACION_POR_DEFECTO = {
  profundidadMaxima: 4,
  presupuestoMs: 240_000,
  timeoutPaginaMs: 30_000,
  concurrencia: 4,
  esperaCapturaMs: 60_000,
  retardoReanudarMs: 5_000,
} as const;

/** Estado persistido de la recuperación: en la meta CLAVE_ESTADO_RECUPERACION (JSON). */
export interface EstadoRecuperacion {
  estado: "capturando" | "en_curso" | "interrumpida" | "terminada";
  inicio: number;
  fin: number | null;
  /** Chats que faltan por resolver. Una reanudación solo toca estos. */
  pendientes: string[];
  /** Resultado por chat ya resuelto: "ok" o un motivo de MOTIVOS_RECUPERACION. */
  resultados: Record<string, string>;
}

/** Lo que la recuperación necesita del servicio. El servicio lo implementa; las pruebas, con fakes. */
export interface PuertosRecuperacion {
  now(): number;
  /** Anclas inferiores de la base (GET /api/gateway/history/anclas). Lanza si la base no responde. */
  listAnchors(): Promise<HistoryAnchor[]>;
  isConnected(): boolean;
  /** JID con el que se pide el historial (un @lid con número conocido se pide por número) y su número si lo hay. */
  resolverJid(jid: string): Promise<{ requestJid: string; pnJid: string | null }>;
  /** Pide una página anterior al cursor. Devuelve el id de la petición ON_DEMAND. Lanza InfraError si no se puede pedir. */
  pedirPagina(key: WAMessageKey, cursorTs: number, count: number): Promise<string>;
  /** Espera la respuesta de una página. Rechaza si no llega en `timeoutMs`. */
  esperarPagina(sessionId: string, timeoutMs: number): Promise<WAMessage[]>;
  /** Ingesta normal de un mensaje de historial (cola, cursor y estado del chat). */
  ingerir(message: WAMessage): void;
  chats(): ChatRow[];
  chat(jid: string): ChatRow | null;
  /**
   * Cambia el estado del tramo reciente. No toca si el backfill antiguo estaba completo (D116). El servicio lo deja
   * pendiente de comunicar al núcleo.
   */
  marcar(jid: string, state: "complete" | "partial", motivo: string): void;
  /** Retiene la etapa del chat mientras su tramo de recuperación recorre páginas (D142). */
  retener(jid: string): void;
  /** Libera la retención al terminar el tramo y vuelca la etapa del chat, ya en orden (D142). */
  liberar(jid: string): void;
  tieneIncidenciaHora(jid: string): boolean;
  observarAnclaSuperior(jid: string, keyJson: string, ts: number): void;
  limpiarAnclasSuperiores(): void;
  leerEstado(): EstadoRecuperacion | null;
  guardarEstado(estado: EstadoRecuperacion): void;
  /** Programa una función tras `ms`. Devuelve la función que la cancela. */
  programar(fn: () => void, ms: number): () => void;
  logger: Logger;
}

/**
 * Resultado de recuperar un chat: "ok" (chat complete), "tramo_cerrado" (tramo reciente cerrado, pero el backfill antiguo no
 * estaba completo: el chat no sube), un motivo, o "sin_cambios" si la base y el gateway no tienen nada del chat.
 */
export type ResultadoChat = "ok" | "tramo_cerrado" | MotivoRecuperacion | typeof MOTIVO_HUECO_SIN_RECUPERAR | "sin_cambios";

interface AnclaInferior {
  providerMessageId: string;
  ts: number;
}

interface AnclaSuperior {
  keyJson: string;
  ts: number;
}

/** Clave JSON de un mensaje recibido: la misma forma que guarda el cursor de recorrido (anchorCursor). */
function claveDeMensaje(key: WAMessageKey): string {
  return JSON.stringify({ remoteJid: key.remoteJid, fromMe: key.fromMe ?? false, id: key.id, participant: key.participant ?? undefined });
}

/** JIDs y alias de chat de un mensaje (remoteJid y remoteJidAlt): para emparejar una página con su petición (D38). */
export function idsDeMensaje(message: WAMessage): string[] {
  const clave = message.key as { remoteJid?: string | null; remoteJidAlt?: string | null };
  return [clave.remoteJid, clave.remoteJidAlt].filter((jid): jid is string => typeof jid === "string" && jid.length > 0);
}

export class Recuperacion {
  private readonly opciones: OpcionesRecuperacion;
  private cancelarProgramada: (() => void) | null = null;
  /** true desde el armado hasta que empieza la recuperación: solo entonces las observaciones cuentan. */
  private capturando = false;
  private corriendo = false;
  private primeraConexion = true;
  /** Instante (ms) en que se cerró la última conexión, hasta la siguiente apertura. Null si la conexión está abierta. */
  private desconectadaDesde: number | null = null;

  constructor(
    private readonly puertos: PuertosRecuperacion,
    opciones: Partial<OpcionesRecuperacion> & Pick<OpcionesRecuperacion, "tamanoPagina">,
  ) {
    this.opciones = { ...OPCIONES_RECUPERACION_POR_DEFECTO, ...opciones };
  }

  /** Conexión cerrada (cualquier cierre). Solo fija el instante de la primera desconexión: un cierre repetido no lo mueve. */
  alDesconectar(): void {
    if (this.desconectadaDesde === null) this.desconectadaDesde = this.puertos.now();
  }

  /**
   * Conexión abierta. La primera de cada proceso arma la recuperación: el proceso estuvo parado, así que hubo apagón. Una
   * reconexión tras una interrupción de la recuperación la reanuda con los pendientes guardados. Cualquier otra reconexión
   * arma una recuperación nueva si la desconexión duró más de VENTANA_RECONEXION_MS (D116). No arma si ya hay una captura
   * pendiente o una recuperación corriendo: una desconexión no duplica la recuperación de otra.
   */
  alConectar(): void {
    const desconectadaDesde = this.desconectadaDesde;
    this.desconectadaDesde = null;
    if (this.primeraConexion) {
      this.primeraConexion = false;
      this.armar();
      return;
    }
    const estado = this.puertos.leerEstado();
    if (estado?.estado === "interrumpida" && !this.corriendo) {
      this.programar(this.opciones.retardoReanudarMs);
      return;
    }
    if (desconectadaDesde === null || this.capturando || this.corriendo) return;
    if (this.puertos.now() - desconectadaDesde > VENTANA_RECONEXION_MS) this.armar();
  }

  /**
   * Armado: borra las anclas superiores de la sesión anterior y deja correr la ventana de captura. Solo cuentan los mensajes
   * recibidos desde aquí (no toca sync_complete ni la marca de sincronización: esa decisión es de sync-marker.ts).
   */
  private armar(): void {
    this.puertos.limpiarAnclasSuperiores();
    this.capturando = true;
    this.puertos.guardarEstado({ estado: "capturando", inicio: this.puertos.now(), fin: null, pendientes: [], resultados: {} });
    this.programar(this.opciones.esperaCapturaMs);
  }

  private programar(ms: number): void {
    this.cancelarProgramada?.();
    this.cancelarProgramada = this.puertos.programar(() => {
      this.cancelarProgramada = null;
      void this.ejecutar().catch((error: unknown) => {
        this.puertos.logger.error({ error: String(error) }, "history.recuperacion_error");
      });
    }, ms);
  }

  /** Mensaje recibido (no propio, con hora válida) durante la ventana de captura: candidato a ancla superior. */
  observarRecibido(jid: string, keyJson: string, ts: number): void {
    if (!this.capturando) return;
    this.puertos.observarAnclaSuperior(jid, keyJson, ts);
  }

  detener(): void {
    this.cancelarProgramada?.();
    this.cancelarProgramada = null;
  }

  /**
   * Corre la recuperación: cierra la ventana de captura, lee las anclas inferiores y recorre cada chat pendiente. Devuelve
   * cuando termina o se interrumpe. Nunca lanza por un chat: una interrupción queda como estado "interrumpida".
   */
  async ejecutar(): Promise<void> {
    if (this.corriendo) return;
    this.corriendo = true;
    this.capturando = false;
    try {
      const inicio = this.puertos.now();
      const previo = this.puertos.leerEstado();
      // Pendientes y resultados se fijan antes de leer la base: si la base no responde, la reanudación los conserva.
      const reanudando = previo?.estado === "interrumpida";
      const pendientes = reanudando ? [...previo.pendientes] : this.puertos.chats().map((chat) => chat.jid);
      const resultados = reanudando ? { ...previo.resultados } : {};
      const estado: EstadoRecuperacion = { estado: "en_curso", inicio, fin: null, pendientes, resultados };
      let anclas: HistoryAnchor[];
      try {
        anclas = await this.puertos.listAnchors();
      } catch (error) {
        this.interrumpir(estado, inicio, `base: ${String(error)}`);
        return;
      }
      this.puertos.guardarEstado(estado);

      const mapa = this.indexarAnclas(anclas);
      const interrupcion = await this.recorrerChats(pendientes, mapa, inicio, estado);
      if (interrupcion) {
        this.interrumpir(estado, inicio, interrupcion.message);
        return;
      }
      estado.estado = "terminada";
      estado.fin = this.puertos.now();
      this.puertos.guardarEstado(estado);
      this.informar(estado, inicio);
    } finally {
      this.corriendo = false;
    }
  }

  private interrumpir(previo: EstadoRecuperacion | null, inicio: number, causa: string): void {
    const estado: EstadoRecuperacion = previo
      ? { ...previo, estado: "interrumpida", inicio, fin: null }
      : { estado: "interrumpida", inicio, fin: null, pendientes: this.puertos.chats().map((c) => c.jid), resultados: {} };
    this.puertos.guardarEstado(estado);
    this.puertos.logger.warn({ pendientes: estado.pendientes.length, causa }, "history.recuperacion_interrumpida");
  }

  private indexarAnclas(anclas: readonly HistoryAnchor[]): Map<string, AnclaInferior> {
    const mapa = new Map<string, AnclaInferior>();
    for (const ancla of anclas) {
      const ts = Math.floor(Date.parse(ancla.occurredAt) / 1000);
      if (!Number.isFinite(ts)) continue;
      mapa.set(ancla.chatKey, { providerMessageId: ancla.providerMessageId, ts });
    }
    return mapa;
  }

  /**
   * Recorre los chats pendientes con `concurrencia` trabajadores. Devuelve la interrupción (InfraError) si alguno la sufre;
   * los demás terminan su chat actual y no empiezan otro.
   */
  private async recorrerChats(
    pendientes: readonly string[],
    anclas: Map<string, AnclaInferior>,
    inicio: number,
    estado: EstadoRecuperacion,
  ): Promise<InfraError | null> {
    const cola = [...pendientes];
    let interrupcion: InfraError | null = null;
    const trabajador = async (): Promise<void> => {
      while (interrupcion === null && cola.length > 0) {
        const jid = cola.shift();
        if (jid === undefined) return;
        try {
          const resultado = await this.recuperarChat(jid, anclas, inicio);
          estado.resultados[jid] = resultado;
        } catch (error) {
          if (error instanceof InfraError) {
            interrupcion = error;
            return;
          }
          // Un fallo inesperado no es un motivo de la lista cerrada: el chat queda sin tocar y se anota en el log.
          this.puertos.logger.error({ chat: maskJid(jid), error: String(error) }, "history.recuperacion_chat_error");
          estado.resultados[jid] = "error_interno";
        }
        estado.pendientes = estado.pendientes.filter((pendiente) => pendiente !== jid);
        this.puertos.guardarEstado(estado);
      }
    };
    const trabajadores = Array.from({ length: Math.min(this.opciones.concurrencia, pendientes.length) }, () => trabajador());
    await Promise.all(trabajadores);
    return interrupcion;
  }

  /** Recupera un chat. Lanza InfraError si la conexión se pierde a mitad: el chat no cambia de estado. */
  private async recuperarChat(jid: string, anclas: Map<string, AnclaInferior>, inicio: number): Promise<ResultadoChat> {
    const chat = this.puertos.chat(jid);
    if (chat === null) return "sin_cambios";
    const { requestJid, pnJid } = await this.puertos.resolverJid(jid).catch(() => ({ requestJid: jid, pnJid: null }));
    const ancla = anclas.get(jid) ?? (pnJid !== null ? anclas.get(pnJid) : undefined) ?? null;

    // Chat sin tráfico tras reconectar: no hay hueco que recuperar. Conserva su estado; solo la completitud (D120) lo
    // puede dar por completo si su backfill antiguo estaba completo.
    if (!tieneTrafico(chat)) {
      this.completar(jid, chat);
      return "sin_cambios";
    }
    const superior = this.anclaSuperiorDe(chat);
    // Hubo tráfico, pero la ancla superior está incompleta: no se puede armar la recuperación.
    if (superior === null) return this.marcarNoRecuperable(jid, "sin_ancla_superior");
    if (ancla === null) return this.marcarNoRecuperable(jid, "ancla_inferior_no_encontrada");
    // La captura ya trajo mensajes hasta la ancla inferior o más allá: no hay hueco que cerrar.
    if (superior.ts <= ancla.ts) return this.cerrar(jid, chat);
    // Las páginas de este tramo van a la etapa del chat y se retienen hasta que el tramo termina (D142): así el volcado
    // no entrega un trozo más reciente antes que el resto. Un corte de conexión deja la retención; al reanudar, el tramo
    // vuelve a recorrer y la etapa se completa sin duplicar (claves naturales).
    this.puertos.retener(jid);
    let resultado: ResultadoChat;
    try {
      resultado = await this.recorrer(jid, requestJid, pnJid, superior, ancla, inicio, chat);
    } catch (error) {
      if (!(error instanceof InfraError)) this.puertos.liberar(jid);
      throw error;
    }
    this.puertos.liberar(jid);
    return resultado;
  }

  private anclaSuperiorDe(chat: ChatRow): AnclaSuperior | null {
    if (chat.anclaSuperiorKey === null || chat.anclaSuperiorTs === null) return null;
    return { keyJson: chat.anclaSuperiorKey, ts: chat.anclaSuperiorTs };
  }

  private marcarNoRecuperable(jid: string, motivo: MotivoRecuperacion): ResultadoChat {
    this.puertos.marcar(jid, "partial", motivo);
    return motivo;
  }

  /**
   * Completitud de un chat sin tráfico tras reconectar (D120): si su backfill antiguo está completo y no tiene huecos
   * registrados, pasa a complete; si no, conserva su estado. Un chat sin tráfico no se marca partial.
   */
  private completar(jid: string, chat: ChatRow): void {
    const decision = estadoPorCompletitud(chat, this.puertos.tieneIncidenciaHora(jid));
    if (decision === null || (decision.state === chat.state && decision.motivo === chat.motivo)) return;
    this.puertos.marcar(jid, decision.state, decision.motivo);
  }

  /**
   * Cierre del tramo reciente (D116). La recuperación cambia solo el estado de ese tramo: el chat pasa a complete únicamente
   * si su backfill antiguo ya estaba complete. Si no lo estaba, el estado queda como está (partial del backfill, o pending
   * mientras el backfill corre) y el resultado es "tramo_cerrado". Con backfill completo, mensajes en cuarentena de hora
   * (D71, P2) lo dejan partial con hora_invalida.
   */
  private cerrar(jid: string, chat: ChatRow): ResultadoChat {
    if (!chat.completoBackfill) return "tramo_cerrado";
    if (this.puertos.tieneIncidenciaHora(jid)) {
      this.puertos.marcar(jid, "partial", "hora_invalida");
      return "hora_invalida";
    }
    // R5: la recuperación ha podido subir el mensaje más reciente conocido; si WhatsApp aún conoce actividad posterior, el
    // tramo no cierra y el chat queda parcial con su causa.
    const fresco = this.puertos.chat(jid) ?? chat;
    if (hayHuecoDetectado(fresco)) {
      this.puertos.marcar(jid, "partial", MOTIVO_HUECO_SIN_RECUPERAR);
      return MOTIVO_HUECO_SIN_RECUPERAR;
    }
    this.puertos.marcar(jid, "complete", "completo_segun_whatsapp");
    return "ok";
  }

  /** Recorrido hacia atrás desde la ancla superior hasta la inferior, con los límites de la recuperación. */
  private async recorrer(
    jid: string,
    requestJid: string,
    pnJid: string | null,
    superior: AnclaSuperior,
    ancla: AnclaInferior,
    inicio: number,
    chat: ChatRow,
  ): Promise<ResultadoChat> {
    const { tamanoPagina, profundidadMaxima, presupuestoMs, timeoutPaginaMs } = this.opciones;
    const chats = [jid, requestJid, pnJid].filter((id): id is string => id !== null);
    let cursor = superior;
    let paginas = 0;
    let motivo: MotivoRecuperacion | null = null;

    while (motivo === null) {
      if (this.puertos.now() - inicio >= presupuestoMs) {
        motivo = "tope_tiempo";
        break;
      }
      if (paginas >= profundidadMaxima) {
        motivo = "tope_profundidad";
        break;
      }
      if (!this.puertos.isConnected()) throw new InfraError("recuperacion: socket_no_conectado");
      paginas += 1;

      const key = { ...(JSON.parse(cursor.keyJson) as WAMessageKey), remoteJid: requestJid };
      let sessionId: string;
      let mensajes: WAMessage[];
      try {
        sessionId = await this.puertos.pedirPagina(key, cursor.ts, tamanoPagina);
        mensajes = await this.puertos.esperarPagina(sessionId, timeoutPaginaMs);
      } catch (error) {
        if (error instanceof InfraError) throw error;
        motivo = "sin_bloque_on_demand";
        break;
      }
      if (mensajes.length === 0) {
        motivo = "ancla_inferior_no_encontrada";
        break;
      }
      // Emparejamiento (D38) como en el backfill: la página debe ser de este chat y anterior a la ancla superior.
      const bloque: BloqueOnDemand = { id: sessionId, mensajes: mensajes.map((m) => ({ jids: idsDeMensaje(m), segundos: messageSeconds(m) })) };
      const [emparejada] = emparejarPeticiones([{ chats, tAncla: cursor.ts }], [bloque]);
      if (emparejada?.tipo !== "emparejada") {
        motivo = "sin_bloque_on_demand";
        break;
      }

      for (const mensaje of mensajes) this.puertos.ingerir(mensaje);
      if (mensajes.some((m) => m.key.id === ancla.providerMessageId)) break;

      const validos = mensajes.flatMap((mensaje) => {
        const segundos = messageSeconds(mensaje);
        return segundos === null ? [] : [{ mensaje, segundos }];
      });
      if (validos.length === 0) {
        motivo = "hora_invalida";
        break;
      }
      const masAntiguo = validos.reduce((a, b) => (b.segundos < a.segundos ? b : a));
      // Sin avance, o ya más allá de la marca de la ancla inferior sin haberla visto: la base no la tiene en WhatsApp.
      if (masAntiguo.segundos >= cursor.ts || masAntiguo.segundos < ancla.ts) {
        motivo = "ancla_inferior_no_encontrada";
        break;
      }
      // Página incompleta: WhatsApp no tiene más historial anterior a este punto.
      if (mensajes.length < tamanoPagina) {
        motivo = "ancla_inferior_no_encontrada";
        break;
      }
      cursor = { keyJson: claveDeMensaje(masAntiguo.mensaje.key), ts: masAntiguo.segundos };
    }

    if (motivo === null) return this.cerrar(jid, chat);
    return this.marcarNoRecuperable(jid, motivo);
  }

  private informar(estado: EstadoRecuperacion, inicio: number): void {
    const porMotivo: Record<string, number> = {};
    for (const resultado of Object.values(estado.resultados)) porMotivo[resultado] = (porMotivo[resultado] ?? 0) + 1;
    this.puertos.logger.info(
      { chats: Object.keys(estado.resultados).length, porMotivo, duracionMs: this.puertos.now() - inicio },
      "history.recuperacion_terminada",
    );
  }
}
