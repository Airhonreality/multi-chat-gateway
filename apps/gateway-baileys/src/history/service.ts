import { BufferJSON, type WAMessage, type WAMessageKey } from "@whiskeysockets/baileys";
import type { Logger } from "pino";
import { HISTORY_CHAT_STATE_BATCH_MAX } from "@agency/contracts";
import type {
  HistoryContent,
  HistoryControlCommand,
  HistoryEventV2,
  HistoryImportState,
  HistoryMedia,
  HistoryProgress,
} from "@agency/contracts";
import type { HistoryConfig } from "../config";
import { CoreHttpError, HISTORY_BATCH_MAX, InfraError, type HistoryCore, type WaChatStateResult } from "../protocol";
import { esEstado, SYNC_TYPE_ON_DEMAND, whatsappStatusOf, type HistoryBatch } from "../socket";
import { comoContratoEstado, EstadosDeChatPendientes, estadoDeChat, type ChatBaileys, type EstadoChatWa } from "./chat-estado";
import { LID_SUFFIX, maskJid, PN_SUFFIX, resolveRequestJid } from "./identity";
import { lidDeTelefono, telefonoDeLid } from "../lid-resolution";
import { enviarMapeosLid, recolectarMapeosLid } from "../lid-identidades";
import { mapWAMessage, messageSeconds, tamanoDeclarado, tieneClaveDeCifrado, tieneUrlDeDescarga, type MapContext } from "./mapper";
import { CuotaReenvios, faseInicial, pasarAPidiendo, type CausaMedio, type DetalleMedio, type FaseMedio } from "./medios";
import { EsperaExponencial } from "./espera-exponencial";
import { RateGuard } from "./rate-guard";
import { CLAVE_ESTADO_RECUPERACION, Recuperacion, type EstadoRecuperacion, type OpcionesRecuperacion, type PuertosRecuperacion } from "./recuperacion";
import {
  PRESUPUESTO_VENTANA_POR_DEFECTO_MS,
  RecuperacionVentana,
  VentanaError,
  type InformeVentana,
  type ParametrosVentana,
  type PuertosVentana,
  type ResultadoIngesta,
} from "./recuperacion-ventana";
import { probeCursorKey, type ProbeRequest } from "./probe";
import { checkHistoryIntegrity } from "./integrity";
import { RECONCILE_INTERVAL_MS, reconcileChats, type ReconcileMode, type ReconcileSummary } from "./reconcile";
import { sha256Hex, uploadMedia, type ObjectUploader, type UploadResult } from "./media";
import { estadoPorCompletitud } from "./completitud";
import { verificacionDeHuecos } from "./huecos";
import { HistoryStore, tieneAnclaValida, type ChatKind, type ChatRow, type QueueItem, type QueueKind } from "./store";
import { emparejarPeticiones, type BloqueOnDemand } from "./emparejamiento";
import { nombresDeMensajes, observacionDeMensaje, type ContactName } from "./contact-names";
import { esNombreReal } from "@agency/core/src/identity";
import { RANGO_FUENTE, resolverNombre, type NombreResuelto, type ObservacionNombre } from "@agency/core/src/pipeline/nombres";

/**
 * Servicio de historial del gateway (plan §3.1, §5, §6, §13.4). Es el único camino de historial:
 *
 *   - Captura: `messaging-history.set` (sincronización y ON_DEMAND) y mensajes realtime que no son
 *     texto entrante (salientes y medios) se convierten a HistoryEventV2 y se encolan en SQLite.
 *   - Lanes: un worker por tipo de elemento con su concurrencia (mensajes 1, medios N, backfill N_chats).
 *   - Backfill: por chat, encadena fetchMessageHistory con el cursor del mensaje más antiguo hasta
 *     agotar el historial, un límite configurado o un error definitivo.
 *   - Orden de entrega (D142): Baileys pagina hacia atrás, así que las páginas de un chat llegan de más reciente a más
 *     antiguo. Sus mensajes se guardan en la etapa del chat (history_stage) y se pasan a la cola, en orden ascendente
 *     (instante, luego providerMessageId) y en una sola transacción, al terminar el chat. En el caso normal cada mensaje
 *     llega al final y el núcleo no renumera. No es absoluto: un mensaje en tiempo real que llega antes que el historial
 *     de su chat, o un volcado por tope de chat (GATEWAY_HISTORY_STAGE_MAX_PER_CHAT), entrega fuera de orden. El núcleo
 *     lo coloca en su posición (D112): el resultado es el mismo, pero hay renumeración. La etapa se retiene mientras el
 *     chat tiene backfill activo o un tramo de recuperación en curso. Se vuelca al terminar, al completarse la
 *     sincronización, al arrancar y en un barrido de un minuto.
 *   - Medios: descarga, reenvío de placeholder si expiró, sha256, subida al almacenamiento, evento.
 *   - Ritmo y pausa: pausa automática ante desconexiones repetidas o 429/403 de WhatsApp; pausa manual
 *     desde el control local. La pausa se persiste en la base y se reanuda solo con orden explícita.
 *   - Progreso: se publica al núcleo cada `progressIntervalMs` y, con retraso corto, tras cada cambio.
 *
 * El realtime de texto entrante no pasa por aquí: sigue yendo como InboundEventV1 (ver reporte).
 */

/** Dependencia de red del servicio. Lo implementa BaileysClient; en tests, un mock. */
export interface HistoryNetwork {
  readonly isConnected: boolean;
  /** `oldestTs` es la marca del cursor en segundos (D27), la misma unidad que la del ancla. */
  fetchOlder(key: WAMessageKey, oldestTs: number, count: number): Promise<string>;
  /** Número (@s.whatsapp.net) de un @lid según el almacén de mapeos de Baileys; null si no se conoce. */
  resolvePn(lid: string): Promise<string | null>;
  /** @lid de un número (@s.whatsapp.net) según el mismo almacén, en sentido inverso; null si no se conoce. Sin red. */
  resolveLid(telefono: string): Promise<string | null>;
  /** `signal` cancela la descarga HTTP. El servicio aplica además su propio límite (ver conLimite). */
  downloadMedia(message: WAMessage, signal?: AbortSignal): Promise<Buffer>;
  requestPlaceholderResend(key: WAMessageKey): Promise<void>;
}

export interface HistoryServiceDeps {
  store: HistoryStore;
  core: HistoryCore;
  net: HistoryNetwork;
  uploader: ObjectUploader;
  config: HistoryConfig;
  organizationId: string;
  channelId: string;
  logger: Logger;
  /** Ruta de history.sqlite. Si se indica, se comprueba su integridad antes de importar nada. */
  historyFile?: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  progressIntervalMs?: number;
  /** Silencio tras el último lote de sincronización antes de arrancar el backfill si WhatsApp no marcó isLatest. */
  syncIdleMs?: number;
  /** Periodo de la reconciliación cola ↔ base (por defecto, 1 hora). */
  reconcileIntervalMs?: number;
  /** Límites de la recuperación tras un apagón (recuperacion.ts). Por defecto, los de OPCIONES_RECUPERACION_POR_DEFECTO. */
  recuperacion?: Partial<OpcionesRecuperacion>;
}

export interface PauseState {
  paused: boolean;
  reason: string | null;
  /** true si la pausa la puso el gateway (señal de límite), false si la pidió el operador. */
  auto: boolean;
}

/** Progreso del contrato más la pausa y los recuentos de D71 (solo en el control local, no en el contrato). */
export type HistoryStatus = HistoryProgress &
  PauseState & {
    /** Mensajes de historial sin hora válida en cuarentena (estado sin_hora de la cola). */
    queueSinHora: number;
    /** Incidencias de hora contadas: una por mensaje en cuarentena, sin duplicar capturas repetidas. */
    incidenciasHoraInvalida: number;
  };

type Lane = readonly QueueKind[];
type Outcome = "processed" | "idle" | "infra";

interface MessagePayload {
  event: HistoryEventV2;
}

interface MediaPayload {
  event: HistoryEventV2;
  /** WAMessage completo serializado con BufferJSON (hace falta para descargar el medio). */
  rawJson: string;
}

/** Mensaje de historial sin hora válida en cuarentena (D71): su WAMessage completo, sin fecha. */
interface SinHoraPayload {
  chatJid: string;
  providerMessageId: string;
  rawJson: string;
}

interface BackfillPayload {
  chatJid: string;
}

/** Sonda controlada (probe.ts). Va en la misma cola (tipo backfill_chat) pero sin chatJid, para que las
 *  consultas por chat (reabrir parciales, reintentos) no la tomen como backfill de un chat real. */
interface ProbePayload {
  probe: ProbeRequest;
}

/** Códigos de núcleo que son de infraestructura (se reintenta sin penalizar el elemento). */
function isInfraStatus(status: number): boolean {
  return status >= 500 || status === 429 || status === 401 || status === 403;
}

/** Fallo del entorno (socket, red, núcleo caído): no gasta intento de la cola. */
function esInfra(error: unknown): boolean {
  return error instanceof InfraError || (error instanceof CoreHttpError && isInfraStatus(error.status));
}

/** Estado que el núcleo conoce para un estado del gateway (DP13): pendiente_de_red se comunica como partial. */
function estadoDelNucleo(state: "complete" | "partial" | "pendiente_de_red"): "complete" | "partial" {
  return state === "complete" ? "complete" : "partial";
}

/** Identificadores de chat de un mensaje de historial: su JID y su alias (remoteJidAlt), los que existan. */
function identificadoresDeMensaje(message: WAMessage): string[] {
  const clave = message.key as { remoteJid?: string | null; remoteJidAlt?: string | null };
  return [clave.remoteJid, clave.remoteJidAlt].filter((jid): jid is string => typeof jid === "string" && jid.length > 0);
}

/** Códigos HTTP de WhatsApp que indican que el medio ya no está disponible (no es un fallo de red). */
const MEDIA_EXPIRED_STATUSES = new Set([403, 404, 410]);

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Ejecuta una operación de red con tiempo límite. Al vencer, cancela la señal que recibe la operación y rechaza con
 * InfraError: el carril no depende de que la red atienda la cancelación, así que nunca se queda colgado. Como
 * InfraError, el elemento vuelve a pendiente sin gastar intento.
 */
function conLimite<T>(ms: number, operacion: string, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const vencimiento = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new InfraError(`infraestructura: ${operacion} sin respuesta tras ${ms} ms`);
      reject(error);
      controller.abort(error);
    }, ms);
  });
  const trabajo = (async () => run(controller.signal))();
  return Promise.race([trabajo, vencimiento]).finally(() => clearTimeout(timer));
}

function withMediaPatch(event: HistoryEventV2, patch: Partial<HistoryMedia>): HistoryEventV2 {
  if (event.content.type !== "media") throw new Error("el evento no contiene medio");
  const content: HistoryContent = { type: "media", media: { ...event.content.media, ...patch } };
  return { ...event, content };
}

/**
 * Ventana de espera tras un fallo de infraestructura (red, socket, núcleo): 1 s, 2 s, 4 s… hasta 60 s. Se aplica a los
 * elementos de la cola, a la publicación de progreso y de estados de chat, y a los estados de chat de WhatsApp. Sin tope
 * de intentos (D103): la espera solo limita la frecuencia, nada se descarta.
 */
const INFRA_ESPERA_BASE_MS = 1_000;
const INFRA_ESPERA_MAX_MS = 60_000;
/**
 * Publicación de progreso. Un cambio de estado sale al momento; otro cambio, como mucho cada 5 s; un progreso
 * igual al último aceptado solo se repite como latido cada 60 s, para que el núcleo siga entregando órdenes de control.
 */
const PROGRESO_INTERVALO_MIN_MS = 5_000;
const PROGRESO_LATIDO_MS = 60_000;
/** Publicación con retraso corto para agrupar los eventos seguidos (cambios de cola, de estado y de chats). */
const PUBLICACION_DEBOUNCE_MS = 2_000;

const DEFAULT_PROGRESS_INTERVAL_MS = 15_000;
/** Estados de chat (H5): espera antes de enviar un lote de la publicación de progreso. */
const CHAT_STATE_FLUSH_MS = 1_000;
/**
 * Estados de chat de WhatsApp (H5): tras el primer fallo se espera lo que ya esperaba el diseño (30 s), y la espera crece
 * hasta el tope común. No es más agresivo que antes: el primer reintento no se adelanta.
 */
const CHAT_STATE_RETRY_BASE_MS = 30_000;
/** Lote máximo de estados de chat por petición (contrato HISTORY_CHAT_STATES_MAX). */
const CHAT_STATE_BATCH_MAX = 100;
/** Estados de chat de WhatsApp (H5) que sobreviven a un reinicio: pendientes de enviar y diferidos (sin conversación). */
const CLAVE_ESTADOS_WA_PENDIENTES = "estados_wa_pendientes";
const CLAVE_ESTADOS_WA_DIFERIDOS = "estados_wa_diferidos";
const DEFAULT_SYNC_IDLE_MS = 30_000;
const EARLY_ON_DEMAND_TTL_MS = 10 * 60_000;
/** Intervalo del barrido de etapas del historial (D142): red de seguridad, no el camino normal. */
const ETAPA_BARRIDO_MS = 60_000;

/**
 * Copia de un lote de mensajes ordenada por hora y, a igualdad, por id (D142). Es el mismo orden que el del núcleo
 * (instante y luego providerMessageId), así que cada chat del lote llega ascendente. Un mensaje sin hora va primero.
 */
function ordenarPorHora(mensajes: readonly WAMessage[]): WAMessage[] {
  return [...mensajes].sort((a, b) => {
    const porHora = (messageSeconds(a) ?? 0) - (messageSeconds(b) ?? 0);
    if (porHora !== 0) return porHora;
    const idA = a.key.id ?? "";
    const idB = b.key.id ?? "";
    return idA < idB ? -1 : idA > idB ? 1 : 0;
  });
}

export class HistoryService {
  private readonly store: HistoryStore;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  private readonly rateGuard: RateGuard;
  private readonly progressIntervalMs: number;
  private readonly syncIdleMs: number;
  /** Cuota de reenvíos al teléfono (D1, DP11). En memoria: la ventana empieza de cero tras reiniciar. */
  private readonly cuotaReenvios: CuotaReenvios;

  private running = false;
  private pause: PauseState;
  private readonly laneLoops: Promise<void>[] = [];
  private readonly onDemandWaiters = new Map<string, { resolve: (messages: WAMessage[]) => void; timer: ReturnType<typeof setTimeout> }>();
  private readonly earlyOnDemand = new Map<string, { messages: WAMessage[]; at: number }>();
  private readonly resendWaiters = new Map<string, (message: WAMessage) => void>();
  /** sessionId de las sondas. Nunca se borran: una respuesta tardía tras el timeout tampoco debe encolarse. */
  private readonly probeSessions = new Set<string>();
  /**
   * Sesiones ON_DEMAND de páginas de la recuperación de ventana. Su respuesta se entrega a la espera sin ingerirla aquí: la
   * recuperación la ingiere con el filtro de fechas. Como en las sondas, se registra tras la petición; la respuesta llega
   * como trama posterior al acuse, así que no se pierde. Una sesión que agota su espera queda aquí hasta su respuesta,
   * para que esa respuesta tardía tampoco entre sin filtro.
   */
  private readonly sesionesVentana = new Set<string>();
  private progressTimer: ReturnType<typeof setInterval> | null = null;
  private pushDebounce: ReturnType<typeof setTimeout> | null = null;
  /** Estados de chat (H5) pendientes de enviar al núcleo. Independientes de los lotes de mensajes. */
  private readonly waChatStates = new EstadosDeChatPendientes();
  /**
   * Estados de chats que el núcleo aún no puede aplicar (sin conversación: `aplicado: false`). No son un error: se guardan
   * aquí y vuelven a la cola cuando llega un mensaje del chat (liberarEstadosWaDiferidos). Se guardan en la base (ver
   * persistirEstadosWa): Baileys no vuelve a informar de los chats al reconectar con la sincronización ya hecha, así que
   * un reinicio no puede depender de ello.
   */
  private readonly waChatDiferidos = new Map<string, EstadoChatWa>();
  /** Lote de estados de chat que se está enviando ahora: sigue contando como pendiente hasta que el núcleo responde. */
  private waChatEnVuelo: EstadoChatWa[] = [];
  private waChatStateTimer: ReturnType<typeof setTimeout> | null = null;
  private waChatStateSending = false;
  /** Estados complete/partial pendientes de comunicar al núcleo (último estado por JID). Se vacía al enviarlos. Solo los que el núcleo conoce (DP13). */
  private readonly chatStateOutbox = new Map<string, "complete" | "partial">();
  /**
   * Último estado que el núcleo aceptó por chat (`updated` distinto de false). Caché de no reenvío: un estado igual a este no
   * se envía. Una entrada por chat conocido: su tamaño es el de la lista de chats, no crece con el tiempo.
   */
  private readonly chatStateEnviado = new Map<string, "complete" | "partial">();
  /**
   * Estados que el núcleo no aplicó porque el chat aún no tiene conversación (nunca llegó un mensaje suyo). No se reenvían
   * hasta que se acepta un lote de mensajes de ese chat (liberarEstadosDiferidos) o en la siguiente pasada de reconciliación
   * aplicada (reenviarEstadosDeChats). Así un chat nuevo cuesta un envío, no un envío por cada cambio de su estado.
   */
  private readonly chatStateDiferido = new Map<string, "complete" | "partial">();
  /** Publicación de progreso en curso (una como máximo) y si hay cambios pendientes de publicar (ver pushProgress). */
  private pushInFlight: Promise<void> | null = null;
  private pushPending = false;
  /** Instante previsto del temporizador de publicación (pushDebounce), para acortarlo si hace falta. */
  private pushDebounceAt = 0;
  /** Último progreso aceptado por el núcleo: su contenido sin hora, el instante del envío y el estado. */
  private ultimoProgreso: { clave: string; enMs: number; estado: HistoryImportState } | null = null;
  /** Ventana de espera de los carriles tras fallos de infraestructura (handleFailure). Compartida por todos los carriles. */
  private readonly infra = new EsperaExponencial(INFRA_ESPERA_BASE_MS, INFRA_ESPERA_MAX_MS);
  /** Ventana de espera de la publicación de progreso y de estados de chat (publishOnce, flushChatStates). */
  private readonly publicacion = new EsperaExponencial(INFRA_ESPERA_BASE_MS, INFRA_ESPERA_MAX_MS);
  /** Ventana de espera del envío de estados de chat de WhatsApp (flushWaChatState). */
  private readonly waChatEspera = new EsperaExponencial(CHAT_STATE_RETRY_BASE_MS, INFRA_ESPERA_MAX_MS);
  private syncIdleTimer: ReturnType<typeof setTimeout> | null = null;
  private reconcileTimer: ReturnType<typeof setInterval> | null = null;
  /** Barrido periódico de etapas (D142): red de seguridad para una etapa que ningún fin de chat llegó a volcar. */
  private etapaTimer: ReturnType<typeof setInterval> | null = null;
  private reconcileRunning = false;
  /** Recuperación de los chats tras un apagón del gateway (U4, D115). */
  private readonly recuperacion: Recuperacion;
  /** Recuperación manual de una ventana de fechas (disparador bajo demanda, recuperacion-ventana.ts). */
  private readonly recuperacionVentana: RecuperacionVentana;

  constructor(private readonly deps: HistoryServiceDeps) {
    this.store = deps.store;
    this.restaurarEstadosWa();
    this.now = deps.now ?? (() => Date.now());
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.random = deps.random ?? Math.random;
    this.progressIntervalMs = deps.progressIntervalMs ?? DEFAULT_PROGRESS_INTERVAL_MS;
    this.syncIdleMs = deps.syncIdleMs ?? DEFAULT_SYNC_IDLE_MS;
    this.cuotaReenvios = new CuotaReenvios(deps.config.resendPerMinute);
    this.rateGuard = new RateGuard({
      disconnectLimit: deps.config.disconnectLimit,
      windowMs: deps.config.disconnectWindowMs,
      now: this.now,
    });
    this.pause = this.readPauseState();
    this.recuperacion = new Recuperacion(this.puertosDeRecuperacion(), { tamanoPagina: deps.config.blockSize, ...deps.recuperacion });
    this.recuperacionVentana = new RecuperacionVentana(this.puertosDeVentana(), {
      tamanoPagina: deps.config.blockSize,
      timeoutPaginaMs: deps.config.responseTimeoutMs,
      presupuestoMs: PRESUPUESTO_VENTANA_POR_DEFECTO_MS,
    });
  }

  /** Puertos del servicio que usa la recuperación tras un apagón (recuperacion.ts). */
  private puertosDeRecuperacion(): PuertosRecuperacion {
    return {
      now: this.now,
      listAnchors: () => this.deps.core.listAnchors(),
      isConnected: () => this.deps.net.isConnected,
      resolverJid: (jid) => resolveRequestJid(jid, (lid) => this.deps.net.resolvePn(lid)),
      pedirPagina: (key, cursorTs, count) => this.pedirPaginaHistorial(key, cursorTs, count),
      esperarPagina: (sessionId, timeoutMs) => this.awaitOnDemand(sessionId, timeoutMs),
      ingerir: (message) => {
        this.enqueueMessage(message, "history", true);
      },
      chats: () => this.store.allChats(),
      chat: (jid) => this.store.getChat(jid),
      marcar: (jid, state, motivo) => this.marcarRecuperacion(jid, state, motivo),
      retener: (jid) => this.store.retenerEtapa(jid, this.now()),
      liberar: (jid) => {
        this.store.liberarEtapa(jid);
        this.volcarEtapaSiListo(jid);
      },
      tieneIncidenciaHora: (jid) => this.store.tieneIncidenciaHora(jid),
      observarAnclaSuperior: (jid, keyJson, ts) => {
        this.store.observarAnclaSuperior(jid, keyJson, ts);
      },
      limpiarAnclasSuperiores: () => this.store.limpiarAnclasSuperiores(),
      leerEstado: () => {
        const raw = this.store.getMeta(CLAVE_ESTADO_RECUPERACION);
        return raw === null ? null : (JSON.parse(raw) as EstadoRecuperacion);
      },
      guardarEstado: (estado) => this.store.setMeta(CLAVE_ESTADO_RECUPERACION, JSON.stringify(estado)),
      programar: (fn, ms) => {
        const timer = setTimeout(fn, ms);
        timer.unref?.();
        return () => clearTimeout(timer);
      },
      logger: this.deps.logger,
    };
  }

  /** Corre la recuperación tras un apagón ahora (el servicio la programa al reconectar). Para pruebas y para el control. */
  async recuperar(): Promise<void> {
    await this.recuperacion.ejecutar();
  }

  /**
   * Recuperación manual de una ventana de fechas (disparador bajo demanda, recuperacion-ventana.ts): pide a WhatsApp el
   * historial anterior a la ancla superior de cada chat hasta el inicio de la ventana. Con el historial desactivado no
   * arranca. Lanza VentanaError (en_curso, desactivado, socket_no_conectado, base_no_disponible).
   */
  async recuperarVentana(parametros: ParametrosVentana): Promise<InformeVentana> {
    if (!this.deps.config.enabled) throw new VentanaError("desactivado", "el historial está desactivado (GATEWAY_HISTORY_SYNC=false)");
    return this.recuperacionVentana.ejecutar(parametros);
  }

  /** Puertos del servicio que usa la recuperación de ventana (recuperacion-ventana.ts). */
  private puertosDeVentana(): PuertosVentana {
    return {
      now: this.now,
      listWindowAnchors: (desdeIso) => this.deps.core.listWindowAnchors(desdeIso),
      chatJids: () => this.store.allChats().map((chat) => chat.jid),
      isConnected: () => this.deps.net.isConnected,
      resolverJid: (jid) => resolveRequestJid(jid, (lid) => this.deps.net.resolvePn(lid)),
      resolverLid: (telefono) => lidDeTelefono(telefono, (pn) => this.deps.net.resolveLid(pn)),
      resolverPn: (lid) => telefonoDeLid(lid, null, (l) => this.deps.net.resolvePn(l)),
      pedirPagina: async (key, cursorTs, count) => {
        const sessionId = await this.pedirPaginaHistorial(key, cursorTs, count);
        this.sesionesVentana.add(sessionId);
        return sessionId;
      },
      esperarPagina: (sessionId, timeoutMs) => this.awaitOnDemand(sessionId, timeoutMs),
      ingerir: (message, chatJid) => this.ingerirDeVentana(message, chatJid),
      retener: (jid) => this.store.retenerEtapa(jid, this.now()),
      liberar: (jid) => {
        this.store.liberarEtapa(jid);
        this.volcarEtapaSiListo(jid);
      },
      logger: this.deps.logger,
    };
  }

  /** Pide una página anterior al cursor. Aplica la pausa automática de WhatsApp (rate guard) y relanza InfraError. */
  private async pedirPaginaHistorial(key: WAMessageKey, cursorTs: number, count: number): Promise<string> {
    try {
      return await this.deps.net.fetchOlder(key, cursorTs, count);
    } catch (error) {
      const reason = this.rateGuard.recordWhatsAppStatus(whatsappStatusOf(error));
      if (reason) {
        this.autoPause(`Pausa automática: ${reason}`);
        throw new InfraError(reason);
      }
      throw error;
    }
  }

  /** Ingesta de una página de la recuperación de ventana: la misma ruta que el historial, con el resultado para el informe. */
  private ingerirDeVentana(message: WAMessage, chatJid: string): ResultadoIngesta {
    // Un mensaje no importable no entra en la cola; si su hora no es válida, la ingesta normal lo deja en cuarentena (D71).
    if (mapWAMessage(message, this.mapContext("history")).status === "skipped") {
      this.enqueueMessage(message, "history", true, true, chatJid);
      return "omitido";
    }
    return this.enqueueMessage(message, "history", true, true, chatJid) ? "nuevo" : "existente";
  }

  /* ------------------------------------------------------------------ */
  /*  Ciclo de vida                                                      */
  /* ------------------------------------------------------------------ */

  start(): void {
    if (this.running) return;
    this.running = true;
    // Integridad antes de tocar la cola: si el fichero está dañado no se importa nada y no se borra nada.
    if (this.deps.config.enabled && this.deps.historyFile !== undefined) {
      const integrity = checkHistoryIntegrity(this.deps.historyFile);
      if (!integrity.ok) {
        this.deps.logger.error({ result: integrity.result }, "history.integrity_failed");
        return;
      }
    }
    const recovered = this.store.recoverRunning(this.now());
    if (recovered > 0) this.deps.logger.info({ recovered }, "history.recovered_running");

    if (this.deps.config.enabled) {
      if (this.store.getMeta("sync_complete") === "1") this.enqueueBackfillForPending();
      // Etapas de chats sin backfill que quedaron de un arranque anterior (D142): se entregan ya, ordenadas.
      this.volcarEtapasListas();
      this.iniciarBarridoEtapas();
      this.startLanes();
      // Reconciliación al arrancar (después de la integridad) y cada hora. Si la base no responde, no reabre nada.
      void this.reconcile("apply");
      this.reconcileTimer = setInterval(() => void this.reconcile("apply"), this.deps.reconcileIntervalMs ?? RECONCILE_INTERVAL_MS);
      this.reconcileTimer.unref?.();
    } else {
      this.deps.logger.info("history.disabled");
    }

    this.progressTimer = setInterval(() => void this.pushProgress(), this.progressIntervalMs);
    this.progressTimer.unref?.();
  }

  stop(): void {
    this.running = false;
    if (this.progressTimer) clearInterval(this.progressTimer);
    if (this.pushDebounce) clearTimeout(this.pushDebounce);
    if (this.syncIdleTimer) clearTimeout(this.syncIdleTimer);
    if (this.reconcileTimer) clearInterval(this.reconcileTimer);
    this.reconcileTimer = null;
    if (this.etapaTimer) clearInterval(this.etapaTimer);
    this.etapaTimer = null;
    this.recuperacion.detener();
    for (const waiter of this.onDemandWaiters.values()) clearTimeout(waiter.timer);
    this.onDemandWaiters.clear();
    this.progressTimer = null;
    this.pushDebounce = null;
    this.syncIdleTimer = null;
  }

  /**
   * Pasada de reconciliación cola ↔ base (ver reconcile.ts). `report` solo evalúa; `apply` reabre los chats
   * que fallan. No se solapan dos pasadas. Nunca lanza: un fallo se registra y no toca la cola.
   */
  async reconcile(mode: ReconcileMode): Promise<ReconcileSummary | null> {
    if (!this.deps.config.enabled || this.reconcileRunning) return null;
    this.reconcileRunning = true;
    try {
      if (mode === "apply") this.reenviarEstadosDeChats();
      const summary = await reconcileChats(
        {
          store: this.store,
          core: this.deps.core,
          logger: this.deps.logger,
          now: this.now,
          pnDeLid: (lid) => this.deps.net.resolvePn(lid),
        },
        mode,
      );
      if (summary.reopened > 0) this.schedulePush();
      return summary;
    } catch (error) {
      this.deps.logger.error({ mode, error: errorMessage(error) }, "history.reconcile_failed");
      return null;
    } finally {
      this.reconcileRunning = false;
    }
  }

  private startLanes(): void {
    const { chatConcurrency, mediaConcurrency } = this.deps.config;
    // Los mensajes van en lotes: el CoreClient agrupa los envíos concurrentes; de uno en uno cada
    // mensaje esperaba el vaciado por tiempo (250 ms) y la cola avanzaba unos 4 mensajes por segundo.
    const lanes: Array<{ kinds: Lane; count: number; name: string; batch: number }> = [
      { kinds: ["message"], count: 1, name: "mensajes", batch: HISTORY_BATCH_MAX },
      { kinds: ["media"], count: mediaConcurrency, name: "medios", batch: 1 },
      { kinds: ["backfill_chat"], count: chatConcurrency, name: "backfill", batch: 1 },
    ];
    for (const lane of lanes) {
      for (let i = 1; i <= lane.count; i += 1) {
        this.laneLoops.push(this.laneLoop(lane.kinds, `${lane.name}-${i}`, lane.batch));
      }
    }
  }

  private async laneLoop(kinds: Lane, name: string, batch: number): Promise<void> {
    while (this.running) {
      // D140: la pausa frena la importación de historial, no el tiempo real. Un carril de mensajes o medios sigue
      // drenando lo que llegó en vivo; el de backfill se detiene del todo.
      const soloTiempoReal = this.pause.paused;
      if (soloTiempoReal && !kinds.some((kind) => kind !== "backfill_chat")) {
        await this.sleep(1_000);
        continue;
      }
      let outcome: Outcome;
      try {
        outcome = await this.processBatch(kinds, batch, soloTiempoReal ? "realtime" : undefined);
      } catch (error) {
        // Un fallo inesperado (p. ej. base cerrada al apagar) no debe tumbar el proceso.
        this.deps.logger.error({ lane: name, error: errorMessage(error) }, "history.lane_error");
        outcome = "infra";
      }
      if (outcome === "infra") {
        // Duerme hasta que venza la ventana compartida (no un contador propio): todos los carriles esperan lo mismo.
        // Sin ventana abierta (un fallo inesperado, no de infraestructura), un segundo.
        const espera = this.infra.esperaMs(this.now());
        this.deps.logger.debug({ lane: name, espera_ms: espera }, "history.lane_backoff");
        await this.sleep(espera > 0 ? espera : 1_000);
      } else if (outcome === "idle") {
        await this.sleep(1_000);
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /*  Captura                                                            */
  /* ------------------------------------------------------------------ */

  /**
   * Nombres de contacto (agenda o pushName). Guardan el nombre por JID con la marca de cada entrada (DP2); el reloj de la
   * tienda solo fija updated_at. No crean chats ni disparan backfill.
   */
  captureContacts(names: readonly ContactName[]): void {
    if (names.length === 0) return;
    this.store.upsertNames(names, this.now());
  }

  /**
   * Nombres de un lote. Si la tienda falla al guardarlos, el lote sigue (sus mensajes no dependen de los nombres) y queda
   * un aviso en el log (D69, alcance 3).
   */
  private capturarNombresDelLote(names: readonly ContactName[]): void {
    try {
      this.captureContacts(names);
    } catch (error) {
      this.deps.logger.warn({ contactos: names.length, error: errorMessage(error) }, "history.names_store_failed");
    }
  }

  /**
   * Lote de `messaging-history.set`. Los nombres del lote son los de sus contactos y los pushName de sus mensajes (unidad 2e,
   * D72): cada pushName es una observación de rango 1 con la hora de su mensaje (ver observacionDeMensaje). Se captura antes
   * de cualquier otra decisión, como los contactos: también en una respuesta de sonda.
   */
  captureSync(batch: HistoryBatch): void {
    const isOnDemand = batch.syncType === SYNC_TYPE_ON_DEMAND;
    // Estado de chats (H5): fijado, archivado y última actividad. Va antes de cualquier decisión, también con el historial apagado.
    this.captureWaChatState(batch.chats, !isOnDemand);
    this.capturarNombresDelLote([...(batch.contacts ?? []), ...nombresDeMensajes(batch.messages)]);
    // Diagnóstico: qué trae cada lote (tipo, cobertura de chats, mensajes y si es el último).
    this.deps.logger.info(
      {
        syncType: batch.syncType,
        isLatest: batch.isLatest,
        chats: batch.chats.length,
        messages: batch.messages.length,
        chatsWithMessages: new Set(batch.messages.map((m) => m.key.remoteJid ?? "")).size,
        peerDataRequestSessionId: batch.peerDataRequestSessionId,
      },
      "history.batch_received",
    );
    if (isOnDemand && batch.peerDataRequestSessionId !== null && this.probeSessions.has(batch.peerDataRequestSessionId)) {
      // Respuesta de una sonda: se empareja por sessionId y no se encola (no mueve cursores ni estado de chats).
      this.answerOnDemand(batch.peerDataRequestSessionId, batch.messages);
      return;
    }
    if (isOnDemand && batch.peerDataRequestSessionId !== null && this.sesionesVentana.has(batch.peerDataRequestSessionId)) {
      // Página de una recuperación de ventana: la recuperación la ingiere con su filtro de fechas (recuperacion-ventana.ts).
      this.sesionesVentana.delete(batch.peerDataRequestSessionId);
      for (const message of batch.messages) this.deliverResend(message);
      this.answerOnDemand(batch.peerDataRequestSessionId, batch.messages);
      return;
    }
    if (!this.deps.config.enabled && !isOnDemand) return;
    if (this.store.getMeta("sync_started") === null) this.store.setMeta("sync_started", String(this.now()));

    // Los estados (status@broadcast) no son chats: ni chat, ni cola, ni progreso (ver esEstado).
    for (const chat of batch.chats) {
      if (esEstado(chat.id)) continue;
      const kind = chat.id.endsWith("@g.us") ? "group" : "individual";
      // Un nombre de chat que no es nombre (handle, número) no se guarda: ver esNombreReal.
      // El evento de la lista de chats no trae tiempo: su marca es el momento de recepción (this.now()).
      this.store.ensureChat(chat.id, kind, esNombreReal(chat.name) ? (chat.name ?? null) : null, this.now());
    }
    // Un lote de sincronización se encola en orden de hora (D142): cada chat llega ascendente dentro del lote. Una página
    // bajo demanda va a la etapa del chat (ver enqueueMessage) y ahí el orden lo fija el volcado, no el lote.
    const mensajes = isOnDemand ? batch.messages : ordenarPorHora(batch.messages);
    for (const message of mensajes) {
      if (esEstado(message.key.remoteJid)) continue;
      // Una sincronización normal (no ON_DEMAND) cuenta como tráfico tras reconectar para la ancla superior (U4).
      if (!isOnDemand) this.observarRecibido(message);
      this.enqueueMessage(message, "history", isOnDemand);
      this.deliverResend(message);
    }

    if (isOnDemand) {
      this.deps.logger.info(
        {
          syncType: batch.syncType,
          peerDataRequestSessionId: batch.peerDataRequestSessionId,
          messages: batch.messages.length,
          remoteJids: [...new Set(batch.messages.map((m) => m.key.remoteJid ?? ""))].slice(0, 5),
        },
        "history.on_demand_response",
      );
      // Los mensajes ya están encolados; ahora se despierta el backfill que esperaba esta respuesta.
      if (batch.peerDataRequestSessionId) this.answerOnDemand(batch.peerDataRequestSessionId, batch.messages);
    } else if (batch.isLatest) {
      this.markSyncComplete();
    } else {
      this.scheduleSyncIdle();
    }
    this.schedulePush();
  }

  /**
   * Reconciliación de fijados (R3): envía al núcleo la lista completa de fijados del canal, tras una instantánea completa.
   * Los @lid van también como número (si se conoce) y como id original: el núcleo no desfija un chat guardado por uno de
   * los dos. Lanza si el núcleo falla: la resincronización entera se reintenta.
   */
  /**
   * Identidades LID (sesión 3): envía al núcleo los pares teléfono ↔ @lid que el almacén de Baileys ya conoce para los chats
   * con número del gateway. Solo lee el almacén (sin red) y no llama al núcleo si no hay pares. Nunca lanza: un fallo se
   * registra y la próxima resincronización lo vuelve a intentar (el núcleo es idempotente).
   */
  async registrarIdentidadesLid(): Promise<void> {
    try {
      const pares = await recolectarMapeosLid(this.store.allChats().map((chat) => chat.jid), (telefono) =>
        lidDeTelefono(telefono, (pn) => this.deps.net.resolveLid(pn)),
      );
      let aplicados = 0;
      const enviados = await enviarMapeosLid(pares, async (lote) => {
        const respuesta = await this.deps.core.postLidIdentities({
          schemaVersion: 1,
          organizationId: this.deps.organizationId,
          channelId: this.deps.channelId,
          provider: "baileys-gateway",
          mapeos: lote,
        });
        aplicados += respuesta.aplicados;
      });
      this.deps.logger.info({ pares: pares.length, enviados, aplicados }, "gateway.identidades_lid.ok");
    } catch (error) {
      this.deps.logger.warn({ error: String(error) }, "gateway.identidades_lid.fallo");
    }
  }

  async enviarFijadosCompletos(chatJids: readonly string[]): Promise<void> {
    const resueltos = await this.resolverLidsDeEstados(chatJids.map((chatJid) => ({ chatJid })));
    const pinnedChatJids = [...new Set([...chatJids, ...resueltos.map((estado) => estado.chatJid)])];
    await this.deps.core.postWaPinsSnapshot({
      schemaVersion: 1,
      organizationId: this.deps.organizationId,
      channelId: this.deps.channelId,
      provider: "baileys-gateway",
      pinnedChatJids,
    });
  }

  /**
   * Estado de chats de WhatsApp (H5). `completo`: lista completa de un lote de historial (un fijado o archivado ausente
   * significa "no"); false en chats.upsert/update (ausente = sin cambio). No crea chats ni toca la cola de mensajes.
   */
  captureWaChatState(chats: readonly ChatBaileys[], completo: boolean): void {
    const estados = chats.flatMap((chat) => {
      if (typeof chat.id !== "string" || esEstado(chat.id)) return [];
      const estado = estadoDeChat(chat, completo);
      return estado ? [estado] : [];
    });
    // Actividad de WhatsApp por chat (R5): se guarda local en segundos y se revisa si hay hueco.
    for (const estado of estados) {
      if (typeof estado.waConversationAt !== "number") continue;
      this.store.setWaConversationTs(estado.chatJid, Math.floor(estado.waConversationAt / 1000));
      this.revisarHuecos(estado.chatJid);
    }
    if (estados.length === 0) return;
    this.waChatStates.add(estados);
    this.persistirEstadosWa();
    this.scheduleWaChatState(CHAT_STATE_FLUSH_MS);
  }

  private scheduleWaChatState(ms: number): void {
    if (this.waChatStateTimer) return;
    this.waChatStateTimer = setTimeout(() => {
      this.waChatStateTimer = null;
      void this.flushWaChatState();
    }, ms);
    this.waChatStateTimer.unref?.();
  }

  /**
   * Envía los estados pendientes en lotes. Un fallo los devuelve a la cola y reintenta más tarde; nunca detiene el
   * historial ni la ingesta de mensajes.
   */
  private async flushWaChatState(): Promise<void> {
    if (this.waChatStateSending) {
      this.scheduleWaChatState(CHAT_STATE_FLUSH_MS);
      return;
    }
    // Tras un fallo, no se vuelve a llamar al núcleo hasta que venza la ventana de este envío.
    const espera = this.waChatEspera.esperaMs(this.now());
    if (espera > 0) {
      this.scheduleWaChatState(espera);
      return;
    }
    const lote = this.waChatStates.take(CHAT_STATE_BATCH_MAX);
    if (lote.length === 0) return;
    this.waChatStateSending = true;
    this.waChatEnVuelo = lote;
    try {
      const contexto = { organizationId: this.deps.organizationId, channelId: this.deps.channelId };
      const aEnviar = await this.resolverLidsDeEstados(lote);
      const resultados = await this.deps.core.postWaChatStates(aEnviar.map((estado) => comoContratoEstado(estado, contexto)));
      this.waChatEspera.exito();
      this.diferirEstadosSinConversacion(aEnviar, resultados);
      if (this.waChatStates.size > 0) this.scheduleWaChatState(CHAT_STATE_FLUSH_MS);
    } catch (error) {
      this.waChatStates.restore(lote);
      const ahora = this.now();
      const { siguienteMs, racha } = this.waChatEspera.fallo(ahora);
      this.deps.logger.warn(
        { error: String(error), estados: lote.length, racha, espera_ms: siguienteMs - ahora, siguiente_intento: new Date(siguienteMs).toISOString() },
        "history.chat_state.push_failed",
      );
      this.scheduleWaChatState(siguienteMs - ahora);
    } finally {
      this.waChatStateSending = false;
      this.waChatEnVuelo = [];
      this.persistirEstadosWa();
    }
  }

  /**
   * Un estado de un chat @lid se envía con su número cuando el almacén de mapeos de Baileys lo conoce, como hace el
   * historial: el núcleo encuentra la conversación por su número (el @lid no tiene alias en el núcleo, y el estado no lo
   * trae). Sin número conocido, se envía tal cual. Se resuelve al enviar, porque el mapeo puede aparecer después de
   * capturar el estado. Un fallo de consulta deja el estado como estaba.
   */
  private async resolverLidsDeEstados(lote: readonly EstadoChatWa[]): Promise<EstadoChatWa[]> {
    return Promise.all(
      lote.map(async (estado) => {
        if (!estado.chatJid.endsWith(LID_SUFFIX)) return estado;
        let pn: string | null;
        try {
          pn = await this.deps.net.resolvePn(estado.chatJid);
        } catch {
          pn = null;
        }
        return pn && pn.endsWith(PN_SUFFIX) ? { ...estado, chatJid: pn } : estado;
      }),
    );
  }

  /** Un estado que el núcleo no pudo aplicar por falta de conversación se difiere; un fallo determinista no se reintenta. */
  private diferirEstadosSinConversacion(lote: readonly EstadoChatWa[], resultados: readonly WaChatStateResult[]): void {
    const porChat = new Map(lote.map((estado) => [estado.chatJid, estado]));
    for (const resultado of resultados) {
      if (!resultado.ok || resultado.aplicado !== false) continue;
      const enviado = porChat.get(resultado.chatJid);
      if (!enviado) continue;
      // Lo enviado es más reciente que lo que ya estaba diferido: sus campos ganan.
      this.waChatDiferidos.set(enviado.chatJid, { ...this.waChatDiferidos.get(enviado.chatJid), ...enviado });
      this.store.increment("chat_state_sin_conversacion");
    }
    this.persistirEstadosWa();
  }

  /** Un mensaje del chat se aceptó: el núcleo ya tiene su conversación y sus estados diferidos vuelven a la cola. */
  private liberarEstadosWaDiferidos(...jids: Array<string | null | undefined>): void {
    let liberado = false;
    for (const jid of jids) {
      if (!jid) continue;
      const estado = this.waChatDiferidos.get(jid);
      if (!estado) continue;
      this.waChatDiferidos.delete(jid);
      // `restore` no pisa un cambio que llegó después a la cola.
      this.waChatStates.restore([estado]);
      liberado = true;
    }
    if (liberado) {
      this.persistirEstadosWa();
      this.scheduleWaChatState(CHAT_STATE_FLUSH_MS);
    }
  }

  /**
   * Guarda en la base los estados de chat (H5) que aún no están en el núcleo: los pendientes, el lote en vuelo y los
   * diferidos. Un fallo de la base no para la ingesta: queda un aviso y el estado sigue en memoria.
   */
  private persistirEstadosWa(): void {
    try {
      const pendientes = [...this.waChatEnVuelo, ...this.waChatStates.snapshot()];
      this.store.setMeta(CLAVE_ESTADOS_WA_PENDIENTES, JSON.stringify(pendientes));
      this.store.setMeta(CLAVE_ESTADOS_WA_DIFERIDOS, JSON.stringify([...this.waChatDiferidos.values()]));
    } catch (error) {
      this.deps.logger.warn({ error: errorMessage(error) }, "history.chat_state_persist_failed");
    }
  }

  /** Al arrancar, recupera los estados de chat (H5) guardados antes de un reinicio. */
  private restaurarEstadosWa(): void {
    const leer = (clave: string): EstadoChatWa[] => {
      const raw = this.store.getMeta(clave);
      if (raw === null) return [];
      try {
        const lista = JSON.parse(raw) as unknown;
        return Array.isArray(lista) ? (lista as EstadoChatWa[]) : [];
      } catch {
        return [];
      }
    };
    const pendientes = leer(CLAVE_ESTADOS_WA_PENDIENTES);
    if (pendientes.length > 0) this.waChatStates.add(pendientes);
    for (const estado of leer(CLAVE_ESTADOS_WA_DIFERIDOS)) this.waChatDiferidos.set(estado.chatJid, estado);
    if (this.waChatStates.size > 0) this.scheduleWaChatState(CHAT_STATE_FLUSH_MS);
  }

  /** Mensaje en tiempo real que no es texto entrante (salientes y medios). */
  captureRealtime(message: WAMessage): void {
    this.deliverResend(message);
    this.observarRecibido(message);
    // Sin hora válida el evento lleva la hora de recepción (mapper, D69): queda un aviso con el id para revisarlo.
    const segundos = messageSeconds(message);
    if (segundos === null) this.deps.logger.warn({ messageId: message.key.id }, "history.hora_invalida_en_vivo");
    this.capturarNombreEnVivo(message, segundos === null ? this.now() : segundos * 1000);
    this.enqueueMessage(message, "realtime");
  }

  /**
   * PushName de un mensaje en vivo que no es texto entrante (un medio entrante, sobre todo; D74): observación de rango 1 con la
   * marca de su hora, o la de recepción si falta (D69). Los mensajes propios, los estados y un grupo sin participante no dan
   * observación (observacionDeMensaje). Un fallo de la tienda no para el mensaje: queda un aviso.
   */
  private capturarNombreEnVivo(message: WAMessage, marcaMs: number): void {
    const observacion = observacionDeMensaje({
      jid: message.key.remoteJid ?? "",
      participant: message.key.participant,
      fromMe: message.key.fromMe === true,
      pushName: message.pushName,
      marcaMs,
    });
    if (!observacion) return;
    try {
      this.captureContacts([observacion]);
    } catch (error) {
      this.deps.logger.warn({ messageId: message.key.id, error: errorMessage(error) }, "history.live_name_store_failed");
    }
  }

  /** Desconexión transitoria (no por cierre de sesión). Puede disparar la pausa automática. */
  /** Conexión abierta: una pausa automática (no la manual) ya no aplica. */
  noteConnected(): void {
    if (this.pause.paused && this.pause.auto) {
      this.deps.logger.info({}, "history.auto_resumed");
      this.setPause({ paused: false, reason: null, auto: false });
    }
    // Los chats que se quedaron parciales por fallos (no por límite) vuelven a intentarse al reconectar.
    const revived = this.store.reviveFailedBackfill(this.now());
    if (revived > 0) this.deps.logger.info({ revived }, "history.partial_reopened");
    // Un chat pendiente_de_red (D38) reanuda su recorrido con la red viva.
    const reabiertos = this.store.reabrirPendientesDeRed(this.now());
    if (reabiertos > 0) this.deps.logger.info({ reabiertos }, "history.pendiente_de_red_reopened");
    // Recuperación tras un apagón (U4): la primera conexión del proceso la arma; una interrumpida se reanuda aquí.
    if (this.deps.config.enabled) this.recuperacion.alConectar();
    this.schedulePush();
  }

  /** Mensaje recibido (no propio, con hora válida) como candidato a ancla superior de la recuperación (U4). */
  private observarRecibido(message: WAMessage): void {
    const jid = message.key.remoteJid;
    const id = message.key.id;
    const segundos = messageSeconds(message);
    if (message.key.fromMe || !jid || !id || segundos === null) return;
    const keyJson = JSON.stringify({ remoteJid: jid, fromMe: false, id, participant: message.key.participant ?? undefined });
    this.recuperacion.observarRecibido(jid, keyJson, segundos);
  }

  /** Cualquier cierre de la conexión (también los que no cuentan para la pausa). Fija el inicio del hueco (U4, D116). */
  noteConnectionClosed(): void {
    this.recuperacion.alDesconectar();
  }

  noteDisconnect(): void {
    const reason = this.rateGuard.recordDisconnect();
    if (reason && this.deps.config.enabled && !this.pause.paused) {
      this.autoPause(`Pausa automática: ${reason}`);
    }
  }

  /** Mensaje propio en tiempo real: sube el mensaje más reciente conocido del chat (R5), sin tocar el cursor (D50). */
  private avanzarMasRecienteSinCursor(message: WAMessage): void {
    const result = mapWAMessage(message, this.mapContext("realtime"));
    if (result.status === "skipped") return;
    const seconds = messageSeconds(message);
    if (seconds === null) return;
    this.store.advanceNewest(result.event.chatJid, seconds);
    this.revisarHuecos(result.event.chatJid);
  }

  /**
   * Texto entrante en tiempo real. Su evento lo publica el núcleo por el flujo normal, así que aquí no se encola nada
   * de mensaje: solo su clave ancla el chat (cursor del backfill) y arranca su backfill si no tiene historial.
   */
  anchorRealtime(message: WAMessage): void {
    if (!this.deps.config.enabled) return;
    // Solo un mensaje recibido ancla por esta vía: el propio no es ancla válida (D50) y no mueve el cursor aquí. Sí cuenta
    // como mensaje conocido del chat para la regla de huecos (R5): sin él, un chat escrito desde el teléfono daría un hueco falso.
    if (message.key.fromMe) {
      this.avanzarMasRecienteSinCursor(message);
      return;
    }
    this.observarRecibido(message);
    const result = mapWAMessage(message, this.mapContext("realtime"));
    if (result.status === "skipped") return;
    const { event, variant } = result;
    this.guardarNombreDeChatSeguro(event.chatJid, event.chatKind as ChatKind, event);
    this.anchorCursor(message, event.chatJid, variant);
  }

  /** Incidencias de hora inválida en historial (mensajes no importados), acumuladas en la tienda (D69). */
  incidenciasHoraInvalida(): number {
    return Number(this.store.getMeta("incidencias_hora_invalida") ?? "0");
  }

  /**
   * Mensaje de historial sin hora válida (D71, P1): se guarda en la cola con estado sin_hora y su WAMessage completo, sin
   * fecharlo ni mover el cursor. Cuenta una incidencia por mensaje (una captura repetida no suma) y el chat no puede quedar
   * complete (P2): si ya lo estaba, pasa a partial con motivo hora_invalida.
   */
  private ponerEnCuarentena(message: WAMessage): boolean {
    const jid = message.key.remoteJid ?? "";
    const id = message.key.id ?? "";
    const payload = { chatJid: jid, providerMessageId: id, rawJson: JSON.stringify(message, BufferJSON.replacer) } satisfies SinHoraPayload;
    const inserted = this.store.enqueueSinHora(`${jid}|${id}|sin_hora`, payload, this.now());
    if (!inserted) return false;
    const total = this.incidenciasHoraInvalida() + 1;
    this.store.setMeta("incidencias_hora_invalida", String(total));
    this.deps.logger.warn({ messageId: id, incidenciasHoraInvalida: total }, "history.hora_invalida");
    if (this.store.getChat(jid)?.state === "complete") this.markChatState(jid, "partial", "hora_invalida");
    return true;
  }

  /** Guarda el nombre de chat del evento. Si la tienda falla, el mensaje sigue su curso y queda un aviso (D69, alcance 3). */
  private guardarNombreDeChatSeguro(jid: string, kind: ChatKind, event: HistoryEventV2): void {
    try {
      this.guardarNombreDeChatDelEvento(jid, kind, event);
    } catch (error) {
      this.deps.logger.warn({ messageId: event.providerMessageId, error: errorMessage(error) }, "history.chat_name_store_failed");
    }
  }

  private mapContext(origin: "history" | "realtime"): MapContext {
    return {
      organizationId: this.deps.organizationId,
      channelId: this.deps.channelId,
      origin,
      recepcionMs: this.now(),
      chatName: (jid, marcaEvento) => this.nombreDeChat(jid, marcaEvento ?? this.now()),
    };
  }

  /**
   * Cursor y backfill de un mensaje de texto o medio del chat. El cursor solo avanza con mensajes RECIBIDOS con
   * timestamp válido: un ancla de mensaje propio (fromMe) da respuestas vacías.
   */
  private anchorCursor(message: WAMessage, jid: string, variant: string): void {
    const seconds = messageSeconds(message);
    // Sin hora válida el mensaje no ancla el cursor ni marca el más reciente (D69).
    if (seconds === null) return;
    if (variant === "msg") {
      const key = message.key;
      const keyJson = JSON.stringify({
        remoteJid: key.remoteJid,
        fromMe: key.fromMe ?? false,
        id: key.id,
        participant: key.participant ?? undefined,
      });
      // El cursor de recorrido (D3) es la ancla recibida si existe; sin ella, el mensaje propio más antiguo. Solo una ancla
      // recibida reabre un chat cerrado o parcial: el mensaje propio no es ancla válida (D50).
      this.store.advanceCursor(jid, keyJson, seconds);
      this.enqueueBackfillIfPending(jid, !key.fromMe);
      this.store.advanceNewest(jid, seconds);
      this.revisarHuecos(jid);
    }
  }

  /**
   * Mapea y encola un mensaje. La clave natural es (chat, id, variante): encolar dos veces lo mismo no crea otro
   * elemento. `etapa` = true para las páginas de historial que Baileys pide hacia atrás (bajo demanda y recuperación):
   * se guardan en la etapa del chat hasta que el chat termina, para entregarlo ordenado (D142). Devuelve true si el
   * elemento es nuevo. El contador de importados suma una vez por mensaje, aunque llegue por historial y por tiempo real.
   */
  /**
   * `chatEtapa`: el chat que se recupera. Solo la recuperación de ventana lo pasa: su etapa, su retención y su contador van
   * por ese chat aunque el mensaje llegue con @lid (el evento conserva su JID y la publicación lo lleva a su número).
   */
  private enqueueMessage(message: WAMessage, origin: "history" | "realtime", etapa = false, deVentana = false, chatEtapa: string | null = null): boolean {
    const result = mapWAMessage(message, this.mapContext(origin));
    if (result.status === "skipped") {
      if (result.reason === "hora_invalida") return this.ponerEnCuarentena(message);
      return false;
    }

    const { event, variant, needsMedia } = result;
    const jid = event.chatJid;
    // La fila de chat es la del chat que se recupera (no la del @lid del mensaje): así no nace un chat @lid aparte.
    this.guardarNombreDeChatSeguro(chatEtapa ?? jid, event.chatKind as ChatKind, event);
    // Una recuperación de ventana solo añade mensajes: no mueve el cursor de backfill (que encolaría el historial completo
    // del chat) ni revisa huecos (que puede cambiar el estado del chat).
    if (!deVentana) this.anchorCursor(message, jid, variant);

    const naturalKey = `${jid}|${event.providerMessageId}|${variant}`;
    const now = this.now();
    // Si el mismo mensaje ya está en la etapa (llegó antes por historial), el realtime no vuelve a contarlo (D142).
    const yaEnEtapa = this.store.estaEnEtapa(naturalKey);
    let inserted: boolean;
    if (etapa) {
      // Página de historial hacia atrás (D142): va a la etapa del chat y no a la cola, para entregarlo ordenado al terminar.
      const instantMs = Date.parse(String(event.occurredAt));
      const ordenable = Number.isFinite(instantMs) ? instantMs : 0;
      const payload = needsMedia
        ? ({ event, rawJson: JSON.stringify(message, BufferJSON.replacer) } satisfies MediaPayload)
        : ({ event } satisfies MessagePayload);
      inserted = this.etapaDeHistorial(chatEtapa ?? jid, naturalKey, ordenable, event.providerMessageId, needsMedia ? "media" : "message", payload, now);
    } else {
      inserted = needsMedia
        ? this.store.enqueue("media", naturalKey, { event, rawJson: JSON.stringify(message, BufferJSON.replacer) } satisfies MediaPayload, now)
        : this.store.enqueue("message", naturalKey, { event } satisfies MessagePayload, now);
    }
    if (inserted && variant === "msg" && !yaEnEtapa) this.store.addChatImported(chatEtapa ?? jid, 1);
    return inserted;
  }

  /**
   * Guarda un mensaje de historial en la etapa de su chat (D142). Con el chat al tope (`stageMaxPerChat`), vuelca antes la
   * etapa como bloque ascendente: es la única salida que acota la base de un chat enorme, y deja un aviso en el log.
   */
  private etapaDeHistorial(
    jid: string,
    naturalKey: string,
    instantMs: number,
    providerMessageId: string,
    kind: "message" | "media",
    payload: unknown,
    now: number,
  ): boolean {
    const tope = this.deps.config.stageMaxPerChat;
    if (this.store.stagedCount(jid) >= tope) {
      const volcados = this.store.flushStage(jid, now);
      this.deps.logger.warn({ chatJid: maskJid(jid), mensajes: volcados, tope }, "history.stage_cap_flush");
    }
    return this.store.stage(jid, naturalKey, instantMs, providerMessageId, kind, payload, now);
  }

  /** Vuelca la etapa de un chat si ya no tiene backfill pendiente ni en curso (D142). */
  private volcarEtapaSiListo(chatJid: string): void {
    if (this.store.backfillActivo(chatJid) || this.store.etapaRetenida(chatJid)) return;
    const volcados = this.store.flushStage(chatJid, this.now());
    if (volcados > 0) this.deps.logger.info({ chatJid: maskJid(chatJid), mensajes: volcados }, "history.stage_flushed");
  }

  /** Vuelca la etapa de todos los chats sin backfill activo (tras sincronizar, al arrancar y en el barrido periódico). */
  private volcarEtapasListas(): void {
    for (const jid of this.store.stagedChatsListos()) this.volcarEtapaSiListo(jid);
  }

  /** Barrido periódico de etapas (D142). Un intervalo de 1 min basta: el volcado normal ocurre al terminar cada chat. */
  private iniciarBarridoEtapas(): void {
    if (this.etapaTimer) return;
    this.etapaTimer = setInterval(() => this.volcarEtapasListas(), ETAPA_BARRIDO_MS);
    this.etapaTimer.unref?.();
  }

  /* ------------------------------------------------------------------ */
  /*  Sincronización y backfill                                          */
  /* ------------------------------------------------------------------ */

  private scheduleSyncIdle(): void {
    if (this.syncIdleTimer) clearTimeout(this.syncIdleTimer);
    this.syncIdleTimer = setTimeout(() => {
      this.syncIdleTimer = null;
      this.markSyncComplete();
    }, this.syncIdleMs);
    this.syncIdleTimer.unref?.();
  }

  private markSyncComplete(): void {
    if (this.syncIdleTimer) {
      clearTimeout(this.syncIdleTimer);
      this.syncIdleTimer = null;
    }
    if (this.store.getMeta("sync_complete") !== "1") {
      this.store.setMeta("sync_complete", "1");
      this.deps.logger.info("history.sync_complete");
    }
    this.enqueueBackfillForPending();
    // Las etapas de chats sin backfill pendiente (completos desde la sincronización) se vuelcan ya (D142).
    this.volcarEtapasListas();
  }

  /**
   * Encola el backfill de todos los chats pendientes con cursor (idempotente por clave natural). Sin límite: la cola
   * es persistente y un lane (GATEWAY_HISTORY_CHAT_CONCURRENCY) atiende un chat a la vez. El orden de encolado es el
   * orden de atención (claim ordena por next_attempt_at, id): primero los chats con mensaje más reciente.
   * Los chats sin cursor no tienen nada que pedir: se completan aquí, sin límite.
   */
  private enqueueBackfillForPending(): void {
    const pending = [...this.store.chatsInState("pending")].sort((x, y) => (y.newestTs ?? y.oldestTs ?? 0) - (x.newestTs ?? x.oldestTs ?? 0));
    for (const chat of pending) {
      if (chat.oldestKey === null) {
        // Sin mensaje recibido con marca válida no hay ancla: no se da por completo (DP6, D50).
        this.markChatState(chat.jid, "partial", "sin_ancla_valida");
        continue;
      }
      this.store.enqueue("backfill_chat", `backfill|${chat.jid}`, { chatJid: chat.jid } satisfies BackfillPayload, this.now());
    }
  }

  /**
   * Encola el backfill de un chat pendiente con cursor. Mientras una sincronización de historial está en curso
   * (sync_started sin sync_complete) no se adelanta: lo hará markSyncComplete. Si WhatsApp nunca manda sincronización
   * (accountSyncCounter > 0 al reconectar, sin sync_started), el primer mensaje realtime con clave ancla el chat y su
   * backfill arranca aquí; así el historial se recupera sin QR.
   */
  private enqueueBackfillIfPending(jid: string, porAncla: boolean): void {
    const syncInProgress = this.store.getMeta("sync_started") !== null && this.store.getMeta("sync_complete") !== "1";
    if (syncInProgress) return;
    const chat = this.store.getChat(jid);
    if (chat && chat.state === "pending" && chat.oldestKey !== null) {
      this.store.enqueue("backfill_chat", `backfill|${jid}`, { chatJid: jid } satisfies BackfillPayload, this.now());
      return;
    }
    // Solo una ancla recibida reabre un chat cerrado sin recorrido (regla A) o parcial por falta de ancla válida (D50).
    if (!porAncla) return;
    if (this.store.reopenUnwalkedChat(jid, this.now()) || this.store.reabrirSinAncla(jid, this.now())) {
      this.deps.logger.info({ jid: maskJid(jid) }, "history.backfill_reopened_with_anchor");
    }
  }

  /**
   * Un paso de backfill de un chat: pide un bloque anterior al cursor, espera su respuesta ON_DEMAND
   * (ya encolada por captureSync) y decide si queda más historial.
   */
  private async backfillStep(item: QueueItem): Promise<void> {
    const parsed = JSON.parse(item.payload) as BackfillPayload | ProbePayload;
    if ("probe" in parsed) {
      await this.probeStep(item, parsed.probe);
      return;
    }
    const { chatJid } = parsed;
    const store = this.store;
    const chat = store.getChat(chatJid);
    if (!chat || chat.state === "complete") {
      store.complete(item.id);
      return;
    }
    const limit = this.deps.config.maxMessagesPerChat;
    if (limit > 0 && chat.messagesImported >= limit) {
      this.markChatState(chatJid, "partial", "limite_mensajes");
      store.complete(item.id);
      this.schedulePush();
      return;
    }
    // Sin cursor no hay de dónde recorrer: no es fin de historial (DP6, D50).
    if (chat.oldestKey === null || chat.oldestTs === null) {
      this.markChatState(chatJid, "partial", "sin_ancla_valida");
      store.complete(item.id);
      this.schedulePush();
      return;
    }

    const before = chat.oldestKey;
    // Un @lid con número conocido en el almacén de mapeos de Baileys se pide por número, siempre (sin
    // flag). Sin mapeo se pide con el JID tal como llegó.
    const { requestJid, pnJid } = await resolveRequestJid(chatJid, (lid) => this.deps.net.resolvePn(lid));
    if (pnJid !== null) {
      this.deps.logger.info({ lid: maskJid(chatJid), pn: maskJid(pnJid) }, "history.identity_resolved");
    }
    const key = { ...(JSON.parse(chat.oldestKey) as WAMessageKey), remoteJid: requestJid };
    let sessionId: string;
    try {
      // El cursor va en SEGUNDOS (D27), la misma unidad que la marca del ancla: no hay conversión ni opción de unidad.
      sessionId = await this.deps.net.fetchOlder(key, chat.oldestTs, this.deps.config.blockSize);
      this.deps.logger.info(
        { chatJid, requestJid: maskJid(requestJid), cursorTs: chat.oldestTs, blockSize: this.deps.config.blockSize, peerDataRequestSessionId: sessionId },
        "history.on_demand_request",
      );
    } catch (error) {
      const reason = this.rateGuard.recordWhatsAppStatus(whatsappStatusOf(error));
      if (reason) {
        this.autoPause(`Pausa automática: ${reason}`);
        throw new InfraError(reason);
      }
      throw error;
    }

    const messages = await this.awaitOnDemand(sessionId);
    // Emparejamiento (D38): una respuesta con mensajes solo vale si es un bloque de este chat con mensajes anteriores al
    // ancla. Si no, el chat queda pendiente_de_red y no se da por completo. Una respuesta vacía la decide el fin (abajo).
    if (messages.length > 0) {
      const bloque: BloqueOnDemand = { id: sessionId, mensajes: messages.map((m) => ({ jids: identificadoresDeMensaje(m), segundos: messageSeconds(m) })) };
      const chats = [chatJid, requestJid, pnJid].filter((jid): jid is string => jid !== null);
      const resultado = emparejarPeticiones([{ chats, tAncla: chat.oldestTs }], [bloque])[0];
      if (resultado?.tipo === "sin_bloque_on_demand") {
        this.markChatState(chatJid, "pendiente_de_red", "sin_bloque_on_demand");
        store.complete(item.id);
        this.deps.logger.warn({ chatJid: maskJid(chatJid), mensajes: messages.length }, "history.sin_bloque_on_demand");
        this.schedulePush();
        return;
      }
    }
    // La respuesta ya está correlacionada con nuestra petición por sessionId. WhatsApp puede devolver los
    // mensajes con el número de teléfono aunque pidamos el @lid: no se filtra por identificador. El cursor del
    // chat pedido avanza con el mensaje más antiguo de la respuesta; si no, el chat parecería estancado.
    // Con cursor entrante, el avance usa solo mensajes entrantes (regla de siempre). Con cursor propio (chat sin
    // ancla entrante, grupo B), la respuesta puede traer solo mensajes propios: el avance usa el más antiguo de
    // cualquier dirección. Si no avanza, el chat queda parcial por cursor_no_avanza (DP6), sin bucles.
    const cursorPropio = (JSON.parse(chat.oldestKey) as WAMessageKey).fromMe === true;
    // Solo mueven el cursor los mensajes con hora válida (D69): sin hora no tienen posición en el historial.
    const avanzables = messages.flatMap((m) => {
      const segundos = messageSeconds(m);
      return segundos !== null && (cursorPropio || !m.key.fromMe) ? [{ mensaje: m, segundos }] : [];
    });
    if (avanzables.length > 0) {
      const oldest = avanzables.reduce((a, b) => (b.segundos < a.segundos ? b : a));
      const { mensaje, segundos } = oldest;
      store.advanceCursor(
        chatJid,
        JSON.stringify({ remoteJid: mensaje.key.remoteJid, fromMe: mensaje.key.fromMe ?? false, id: mensaje.key.id, participant: mensaje.key.participant ?? undefined }),
        segundos,
      );
    }
    const after = store.getChat(chatJid) ?? chat;
    const avanzo = after.oldestKey !== before;
    // Fin de historial (D3): una respuesta vacía, o menor que el límite, cierra el recorrido. Solo con ancla válida.
    if (messages.length === 0 || (avanzo && messages.length < this.deps.config.blockSize)) {
      this.cerrarRecorrido(chatJid, after);
      store.complete(item.id);
      this.schedulePush();
      return;
    }
    // Respuesta no vacía que no avanza el cursor: parcial, nunca completo (DP6).
    if (!avanzo) {
      this.markChatState(chatJid, "partial", "cursor_no_avanza");
      store.complete(item.id);
      this.schedulePush();
      return;
    }

    store.setChatState(chatJid, "importing");
    store.requeue(item.id, this.now() + this.pauseDelay());
    this.schedulePush();
  }

  /**
   * Nombre del chat para los eventos (DP2, función de la etapa de nombres): la agenda, el nombre de chat de WhatsApp o el
   * pushName, por rango; dentro del rango, la marca más reciente. Se devuelve con su rango y su marca para que el núcleo
   * aplique la misma regla. La observación del chat lleva la marca del evento (sin tiempo, la de recepción). Sin nombre
   * real, null (no se inventa).
   */
  private nombreDeChat(jid: string, marcaEvento: number): NombreResuelto | null {
    const observaciones: ObservacionNombre[] = [];
    const nombreGuardado = this.nombreDeNombres(jid);
    if (nombreGuardado) observaciones.push(nombreGuardado);
    const chat = this.store.getChat(jid);
    if (chat?.displayName) {
      // La observación del chat lleva la marca del evento (DP2), no la guardada. Un nombre guardado sin marca es anterior
      // a la unidad 2b: cuenta como rango 0 (heredado) y pierde frente a cualquier nombre con rango.
      const rango = chat.displayNameMarca === null ? 0 : RANGO_FUENTE.chat;
      observaciones.push({ id: jid, texto: chat.displayName, fuente: "chat", marca: marcaEvento, rango });
    }
    return resolverNombre(observaciones);
  }

  /**
   * Nombre real que la tienda guarda para un JID (agenda o pushName del historial), con su rango y su marca (DP2). Lo usan
   * el camino en vivo (mensaje entrante de un contacto conocido) y el historial (un @lid con número conocido). Null si no hay.
   */
  nombreGuardado(jid: string): NombreResuelto | null {
    const observacion = this.nombreDeNombres(jid);
    return observacion ? resolverNombre([observacion]) : null;
  }

  /** Observación del nombre que la tienda guarda para el JID (agenda o pushName), con su rango y su marca. */
  private nombreDeNombres(jid: string): ObservacionNombre | null {
    const known = this.store.getName(jid);
    if (!known) return null;
    return {
      id: jid,
      texto: known.name,
      fuente: known.source === "address_book" ? "agenda" : "pushName",
      marca: known.marca,
      rango: known.rango,
    };
  }

  /**
   * Guarda el nombre de chat de WhatsApp que trae un evento de historial, con su marca. Solo cuenta el de rango 2: el
   * resto (agenda o pushName) ya lo guarda la tienda de nombres y no se mezcla en el nombre de chat (DP2).
   */
  private guardarNombreDeChatDelEvento(
    jid: string,
    kind: ChatKind,
    event: {
      chatDisplayName?: string | null | undefined;
      chatDisplayNameRango?: number | null | undefined;
      chatDisplayNameMarca?: number | null | undefined;
    },
  ): void {
    const esNombreDeChat = event.chatDisplayNameRango === RANGO_FUENTE.chat;
    this.store.ensureChat(jid, kind, esNombreDeChat ? (event.chatDisplayName ?? null) : null, event.chatDisplayNameMarca ?? this.now());
  }

  /**
   * Cambia el estado de un chat con su motivo y lo deja pendiente de comunicar al núcleo (ver flushChatStates). El núcleo
   * solo admite pending, importing, complete y partial: pendiente_de_red se le comunica como partial (DP13).
   */
  private markChatState(jid: string, state: "complete" | "partial" | "pendiente_de_red", motivo: string | null = null): void {
    this.store.setChatState(jid, state, motivo);
    this.chatStateOutbox.set(jid, estadoDelNucleo(state));
    // Un backfill que termina completo no da por bueno un chat cuya actividad en WhatsApp supera su último mensaje (R5).
    if (state === "complete") this.revisarHuecos(jid);
  }

  /**
   * Revisión de huecos de un chat (R5, D129). Guarda el motivo de no verificable y aplica el estado que da la regla de
   * huecos.ts: un hueco pasa a partial con su causa, y un chat cuyo hueco ya se recuperó vuelve a complete. No cambia
   * mensajes ni chats sin historial antiguo completo.
   */
  private revisarHuecos(jid: string): void {
    const chat = this.store.getChat(jid);
    if (!chat) return;
    const noVerificable = verificacionDeHuecos(chat);
    if (noVerificable !== chat.huecosNoVerificables) this.store.setHuecosNoVerificables(jid, noVerificable);
    const decision = estadoPorCompletitud(chat, this.store.tieneIncidenciaHora(jid));
    if (decision === null || (decision.state === chat.state && decision.motivo === chat.motivo)) return;
    this.marcarRecuperacion(jid, decision.state, decision.motivo);
  }

  /**
   * Estado del tramo reciente, fijado por la recuperación tras un apagón (D116). No cambia si el backfill antiguo del chat
   * estaba completo: solo el backfill escribe completo_backfill (store.setChatState).
   */
  private marcarRecuperacion(jid: string, state: "complete" | "partial", motivo: string): void {
    this.store.setEstadoRecuperacion(jid, state, motivo);
    this.chatStateOutbox.set(jid, estadoDelNucleo(state));
  }

  /**
   * Fin de un recorrido (D3): completo_segun_whatsapp solo con ancla válida (mensaje recibido con marca válida). Sin ella,
   * partial por falta de ancla: un chat sin ancla no se da por completo (DP6, D50). Con ancla pero con una incidencia de hora
   * sin resolver, partial con motivo hora_invalida (D71, P2); sin ancla, prevalece sin_ancla_valida.
   */
  private cerrarRecorrido(jid: string, chat: ChatRow): void {
    if (tieneAnclaValida(chat)) {
      if (this.store.tieneIncidenciaHora(jid)) {
        this.markChatState(jid, "partial", "hora_invalida");
        this.deps.logger.info({ chatJid: jid }, "history.chat_partial_hora_invalida");
        return;
      }
      this.markChatState(jid, "complete", "completo_segun_whatsapp");
      this.deps.logger.info({ chatJid: jid }, "history.chat_complete");
      return;
    }
    this.markChatState(jid, "partial", "sin_ancla_valida");
    // Estado legítimo (DP6): WhatsApp respondió sin más mensajes y el chat no tiene ancla entrante (cursor propio). Es un
    // resultado por chat, no un fallo: se cuenta en el almacén y se registra en nivel debug.
    this.store.increment("chat_sin_ancla_valida");
    this.deps.logger.debug({ chatJid: jid }, "history.chat_partial_sin_ancla");
  }

  /**
   * Envía al núcleo los estados pendientes, en lotes de hasta HISTORY_CHAT_STATE_BATCH_MAX chats (un POST por lote). Un
   * estado igual al último aceptado no se envía, y un chat sin conversación se difiere (ver tomarLotesDeEstados). Si falla
   * la red o el núcleo, lo no enviado vuelve a la cola sin pisar un cambio posterior, y se reintenta en la siguiente
   * publicación.
   */
  private async flushChatStates(): Promise<void> {
    const lotes = this.tomarLotesDeEstados();
    for (let i = 0; i < lotes.length; i += 1) {
      const lote = lotes[i]!;
      let resultados: Awaited<ReturnType<HistoryCore["postChatStates"]>>;
      try {
        resultados = await this.deps.core.postChatStates(lote.map(([chatJid, state]) => ({ chatJid, state })));
      } catch (error) {
        for (const pendiente of lotes.slice(i)) {
          for (const [jid, state] of pendiente) if (!this.chatStateOutbox.has(jid)) this.chatStateOutbox.set(jid, state);
        }
        const ahora = this.now();
        const { siguienteMs, racha } = this.publicacion.fallo(ahora);
        this.deps.logger.warn(
          { error: errorMessage(error), racha, espera_ms: siguienteMs - ahora, siguiente_intento: new Date(siguienteMs).toISOString() },
          "history.chat_state_post_failed",
        );
        this.programarPublicacion(siguienteMs - ahora);
        return;
      }
      this.publicacion.exito();
      let sinConversacion = 0;
      lote.forEach(([jid, state], n) => {
        if (resultados[n]?.updated === false) {
          this.chatStateDiferido.set(jid, state);
          this.store.increment("chat_state_sin_conversacion");
          sinConversacion += 1;
        } else {
          this.chatStateEnviado.set(jid, state);
        }
      });
      this.deps.logger.info({ estados: lote.length, sinConversacion }, "history.chat_state_lote");
    }
  }

  /**
   * Saca de la cola los estados que hay que enviar, agrupados en lotes. No saca los que ya son el último aceptado por el
   * núcleo (sin cambio real) ni los de un chat diferido: estos se guardan con su último valor hasta que se libere el chat.
   */
  private tomarLotesDeEstados(): Array<Array<[string, "complete" | "partial"]>> {
    const lotes: Array<Array<[string, "complete" | "partial"]>> = [];
    let lote: Array<[string, "complete" | "partial"]> = [];
    for (const [jid, state] of this.chatStateOutbox) {
      this.chatStateOutbox.delete(jid);
      if (this.chatStateEnviado.get(jid) === state) continue;
      if (this.chatStateDiferido.has(jid)) {
        this.chatStateDiferido.set(jid, state);
        continue;
      }
      lote.push([jid, state]);
      if (lote.length === HISTORY_CHAT_STATE_BATCH_MAX) {
        lotes.push(lote);
        lote = [];
      }
    }
    if (lote.length > 0) lotes.push(lote);
    return lotes;
  }

  /**
   * Un lote de mensajes de un chat se aceptó: el núcleo ya tiene su conversación. Su estado diferido (y el de su alias, si
   * lo hay) vuelve a la cola para enviarse en la siguiente publicación.
   */
  private liberarEstadosDiferidos(...jids: Array<string | null | undefined>): void {
    let liberado = false;
    for (const jid of jids) {
      if (!jid) continue;
      const state = this.chatStateDiferido.get(jid);
      if (state === undefined) continue;
      this.chatStateDiferido.delete(jid);
      if (!this.chatStateOutbox.has(jid)) this.chatStateOutbox.set(jid, state);
      liberado = true;
    }
    if (liberado) this.schedulePush();
  }

  /** Encola una sonda controlada (probe.ts). Devuelve false si ya existía una con ese id. */
  requestProbe(request: ProbeRequest): boolean {
    const payload: ProbePayload = { probe: request };
    const inserted = this.store.enqueue("backfill_chat", `probe|${request.id}`, payload, this.now());
    this.schedulePush();
    return inserted;
  }

  /**
   * Una sonda: UNA petición ON_DEMAND con el JID y el cursor pedidos (cursor en segundos), espera su respuesta
   * emparejada por sessionId y la registra. Sin reintentos (cada reintento sería otra petición a WhatsApp),
   * sin cambiar cursores ni estado de chats, y con las mismas guardas de límite que el backfill.
   */
  private async probeStep(item: QueueItem, probe: ProbeRequest): Promise<void> {
    const store = this.store;
    const started = this.now();
    this.deps.logger.info(
      { probeId: probe.id, requestJid: maskJid(probe.jid), cursorTs: probe.cursorTs, cursorFromMe: probe.cursorFromMe, limit: probe.limit },
      "history.probe_request",
    );
    let sessionId: string;
    try {
      sessionId = await this.deps.net.fetchOlder(probeCursorKey(probe), probe.cursorTs, probe.limit);
    } catch (error) {
      const reason = this.rateGuard.recordWhatsAppStatus(whatsappStatusOf(error));
      if (reason) this.autoPause(`Pausa automática: ${reason}`);
      this.deps.logger.warn({ probeId: probe.id, error: errorMessage(error) }, "history.probe_error");
      store.complete(item.id);
      this.schedulePush();
      return;
    }

    this.probeSessions.add(sessionId);
    let messages: WAMessage[];
    try {
      messages = await this.awaitOnDemand(sessionId);
    } catch (error) {
      this.deps.logger.warn({ probeId: probe.id, peerDataRequestSessionId: sessionId, error: errorMessage(error) }, "history.probe_error");
      store.complete(item.id);
      this.schedulePush();
      return;
    }

    const seconds = messages.map(messageSeconds).filter((s): s is number => s !== null);
    const oldestTs = seconds.length > 0 ? Math.min(...seconds) : null;
    const newestTs = seconds.length > 0 ? Math.max(...seconds) : null;
    this.deps.logger.info(
      {
        probeId: probe.id,
        peerDataRequestSessionId: sessionId,
        requestJid: maskJid(probe.jid),
        messages: messages.length,
        oldestTs,
        oldestAt: oldestTs === null ? null : new Date(oldestTs * 1000).toISOString(),
        newestTs,
        newestAt: newestTs === null ? null : new Date(newestTs * 1000).toISOString(),
        responseMs: this.now() - started,
        remoteJids: [...new Set(messages.map((m) => maskJid(m.key.remoteJid ?? "")))].slice(0, 5),
      },
      "history.probe_response",
    );
    store.complete(item.id);
    this.schedulePush();
  }

  private awaitOnDemand(sessionId: string, timeoutMs: number = this.deps.config.responseTimeoutMs): Promise<WAMessage[]> {
    const early = this.earlyOnDemand.get(sessionId);
    if (early) {
      this.earlyOnDemand.delete(sessionId);
      return Promise.resolve(early.messages);
    }
    return new Promise<WAMessage[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.onDemandWaiters.delete(sessionId);
        reject(new Error("timeout esperando la respuesta de historial bajo demanda"));
      }, timeoutMs);
      this.onDemandWaiters.set(sessionId, {
        resolve: (messages) => {
          clearTimeout(timer);
          resolve(messages);
        },
        timer,
      });
    });
  }

  private answerOnDemand(sessionId: string, messages: WAMessage[]): void {
    const waiter = this.onDemandWaiters.get(sessionId);
    if (waiter) {
      this.onDemandWaiters.delete(sessionId);
      waiter.resolve(messages);
      return;
    }
    // La respuesta llegó antes de que el backfill registrara su espera.
    const now = this.now();
    for (const [id, entry] of this.earlyOnDemand) {
      if (now - entry.at > EARLY_ON_DEMAND_TTL_MS) this.earlyOnDemand.delete(id);
    }
    this.earlyOnDemand.set(sessionId, { messages, at: now });
  }

  /* ------------------------------------------------------------------ */
  /*  Medios                                                             */
  /* ------------------------------------------------------------------ */

  /**
   * Un medio, en un solo camino (D1, diseño §2.3). Estados vivos en la fase guardada: pendiente, en_espera_infra,
   * pidiendo_reenvio, descargando, reintento_red. Estados finales: disponible, o no_disponible con causa.
   */
  private async mediaStep(item: QueueItem): Promise<void> {
    const payload = JSON.parse(item.payload) as MediaPayload;
    const raw = JSON.parse(payload.rawJson, BufferJSON.reviver) as WAMessage;

    // Cierre interrumpido: la causa ya está guardada en la cola y solo falta publicarla.
    if (item.fase?.estado === "no_disponible") {
      await this.publicarFinal(item, payload.event, item.fase);
      return;
    }

    // El mensaje se publica antes de descargar el medio, con el medio todavía pendiente (sin objeto ni motivo). Así el
    // chat existe en la bandeja aunque la descarga tarde o falle: un chat cuyo único mensaje es un medio no tendría
    // conversación. La versión con el medio resuelto se publica al final, con la misma clave del proveedor.
    await this.postHistory(payload.event);

    const ahora = this.now();
    let fase = item.fase ?? faseInicial(ahora);
    let mensaje = raw;

    // El socket cayó durante la descarga: si vuelve, el medio cuenta una reconexión y se reintenta. Si el tope de
    // infraestructura se alcanza (más de mediaPhaseCapMs, o infraReconnectLimit reconexiones sin descarga), el medio pide
    // el reenvío una vez (infra_agotada); si ya lo pidió, se cierra con error_descarga_persistente (I-F1, I-F2).
    if (fase.estado === "en_espera_infra") {
      const agotadoEnTiempo = ahora - fase.desde >= this.deps.config.mediaPhaseCapMs;
      if (!agotadoEnTiempo) {
        if (!this.deps.net.isConnected) this.esperarInfra(item, fase);
        fase = { ...fase, estado: "descargando", reconexiones: fase.reconexiones + 1 };
      }
      if (agotadoEnTiempo || fase.reconexiones >= this.deps.config.infraReconnectLimit) {
        if (fase.reenvioIntentado) {
          await this.finalizarMedio(item, payload.event, "error_descarga_persistente", "infra_agotada", fase);
          return;
        }
        fase = pasarAPidiendo(fase, "infra_agotada", ahora);
      }
      this.store.guardarFase(item.id, fase);
    }

    // Antes del primer reenvío, si el medio no se puede descargar tal como llegó, se pide el reenvío sin intentar la
    // descarga (sin URL, fuera de la ventana de retención, sin clave o demasiado grande: D1, D42, D51).
    if (!fase.reenvioIntentado) {
      const motivo = this.motivoAntesDeDescargar(mensaje);
      if (motivo !== null) fase = pasarAPidiendo(fase, motivo, ahora);
    }

    if (fase.estado === "pidiendo_reenvio") {
      const resuelto = await this.pedirReenvio(item, payload.event, mensaje, fase);
      if (resuelto === null) return;
      mensaje = resuelto.raw;
      fase = resuelto.fase;
    }
    await this.descargarYSubir(item, payload.event, mensaje, fase);
  }

  /** Motivo por el que el medio, tal como llegó, no se intenta descargar (sin red), o null si se descarga. */
  private motivoAntesDeDescargar(raw: WAMessage): DetalleMedio | null {
    // Sin url ni thumbnailDirectPath no hay de dónde descargar (p. ej. "ver una vez" en el historial).
    if (!tieneUrlDeDescarga(raw)) return "sin_url_en_historial";
    // Fuera de la ventana de retención WhatsApp ya no sirve el medio: sin descargar, a reenvío (sin importar la antigüedad).
    if (this.beyondMediaRetention(raw)) return "fuera_de_retencion";
    if (!tieneClaveDeCifrado(raw)) return "sin_mediakey_en_historial";
    // El tamaño se comprueba al empezar la descarga, sin bytes (D42): un medio mayor que el límite no se baja.
    const tamano = tamanoDeclarado(raw);
    if (tamano !== null && tamano > this.deps.config.maxMediaBytes) return "demasiado_grande";
    return null;
  }

  /** El socket no está: el medio queda en en_espera_infra (con su hora de inicio) y el fallo no gasta intento. */
  private esperarInfra(item: QueueItem, fase: FaseMedio): never {
    const enEspera: FaseMedio = fase.estado === "en_espera_infra" ? fase : { ...fase, estado: "en_espera_infra", desde: this.now() };
    this.store.guardarFase(item.id, enEspera);
    throw new InfraError("socket_no_conectado");
  }

  /**
   * Descarga el medio y, si llega, lo sube y lo cierra. Un medio que caduca pide el reenvío una vez; si la versión del
   * teléfono también caduca, el teléfono no tiene el medio (telefono_sin_medio).
   */
  private async descargarYSubir(item: QueueItem, event: HistoryEventV2, raw: WAMessage, fase: FaseMedio): Promise<void> {
    if (!this.deps.net.isConnected) this.esperarInfra(item, fase);
    let bytes: Buffer;
    try {
      bytes = await this.descargar(raw);
    } catch (error) {
      // Un tiempo límite es infraestructura: el elemento vuelve a pendiente sin gastar intento.
      if (error instanceof InfraError) throw error;
      if (!this.deps.net.isConnected) this.esperarInfra(item, fase);
      const status = whatsappStatusOf(error);
      // Sin código HTTP, o con uno que no es de caducidad, es red: lo decide el reintento (fallarMedio).
      if (status === undefined || !MEDIA_EXPIRED_STATUSES.has(status)) throw error;
      if (fase.reenvioIntentado) {
        await this.finalizarMedio(item, event, "telefono_sin_medio", "expirado_tras_reenvio", fase);
        return;
      }
      const resuelto = await this.pedirReenvio(item, event, raw, pasarAPidiendo(fase, null, this.now()));
      if (resuelto !== null) await this.descargarYSubir(item, event, resuelto.raw, resuelto.fase);
      return;
    }
    await this.subirYCerrar(item, event, bytes, fase);
  }

  /** Sube el medio ya descargado y lo cierra como disponible. Un fallo de subida lo decide el reintento. */
  private async subirYCerrar(item: QueueItem, event: HistoryEventV2, bytes: Buffer, fase: FaseMedio): Promise<void> {
    const sha256 = sha256Hex(bytes);
    const mimeType = event.content.type === "media" ? event.content.media.mimeType : "application/octet-stream";
    const startedAt = this.now();
    let upload: UploadResult;
    try {
      upload = await uploadMedia(
        { core: this.deps.core, uploader: this.deps.uploader, sleep: this.sleep, partRetries: 3, retryBaseMs: 1_000 },
        { bytes, sha256, mimeType },
      );
    } catch (error) {
      // Diagnóstico: duración total de la subida fallida (todos sus reintentos). Sin URL ni datos del contacto.
      this.deps.logger.warn(
        { kind: item.kind, id: item.id, ms: this.now() - startedAt, error: errorMessage(error) },
        "history.upload_failed",
      );
      throw error;
    }
    await this.postHistory(withMediaPatch(event, { sha256, objectKey: upload.objectKey, fileSize: bytes.length, unavailableReason: null }));
    this.store.completarMedio(item.id, { ...fase, estado: "disponible", causa: null, subida: upload.uploaded, desde: this.now() });
  }

  /**
   * Pide al teléfono la versión del mensaje: una sola petición por medio (I-F2), dentro de la cuota de reenvíos (DP11,
   * los que sobran esperan en pidiendo_reenvio) y del tope de la cola (I-F1). Devuelve la versión con la que seguir
   * descargando, o null si el medio ya quedó cerrado o aplazado.
   */
  private async pedirReenvio(
    item: QueueItem,
    event: HistoryEventV2,
    raw: WAMessage,
    fase: FaseMedio,
  ): Promise<{ raw: WAMessage; fase: FaseMedio } | null> {
    const ahora = this.now();
    const porTamano = fase.detalle === "demasiado_grande";
    if (ahora - fase.desde >= this.deps.config.mediaPhaseCapMs) {
      await this.finalizarMedio(item, event, "error_descarga_persistente", porTamano ? "demasiado_grande" : "cola_reenvio_agotada", fase);
      return null;
    }
    // La fase se guarda antes de cualquier espera: así un socket caído o una cuota agotada no reinician el tope.
    this.store.guardarFase(item.id, fase);
    if (!this.deps.net.isConnected) throw new InfraError("socket_no_conectado");
    if (!this.cuotaReenvios.tomar(ahora)) {
      this.store.release(item.id, this.cuotaReenvios.proximoHueco(ahora), "cuota de reenvíos agotada");
      return null;
    }
    const respuesta = await this.requestResend(raw);
    if (respuesta === null) {
      await this.finalizarMedio(
        item,
        event,
        porTamano ? "error_descarga_persistente" : "telefono_no_responde",
        porTamano ? "demasiado_grande" : fase.detalle,
        fase,
      );
      return null;
    }
    const fallo = this.fallaRespuesta(respuesta, porTamano, fase.detalle);
    if (fallo !== null) {
      await this.finalizarMedio(item, event, fallo.causa, fallo.detalle, fase);
      return null;
    }
    // Llega la versión del teléfono con medio y clave: pasa a descargando y es la que se baja desde ahora.
    const enDescarga: FaseMedio = { ...fase, estado: "descargando", desde: this.now() };
    const payload: MediaPayload = { event, rawJson: JSON.stringify(respuesta, BufferJSON.replacer) };
    this.store.guardarFaseYPayload(item.id, enDescarga, JSON.stringify(payload));
    return { raw: respuesta, fase: enDescarga };
  }

  /** Causa final de una versión del teléfono que no sirve para descargar, o null si sirve. */
  private fallaRespuesta(
    respuesta: WAMessage,
    porTamano: boolean,
    detalle: DetalleMedio | null,
  ): { causa: CausaMedio; detalle: DetalleMedio | null } | null {
    const tamano = tamanoDeclarado(respuesta);
    if (tamano !== null && tamano > this.deps.config.maxMediaBytes) return { causa: "error_descarga_persistente", detalle: "demasiado_grande" };
    if (!tieneClaveDeCifrado(respuesta)) {
      return porTamano ? { causa: "error_descarga_persistente", detalle: "demasiado_grande" } : { causa: "sin_clave", detalle };
    }
    if (!tieneUrlDeDescarga(respuesta)) {
      return porTamano ? { causa: "error_descarga_persistente", detalle: "demasiado_grande" } : { causa: "telefono_sin_medio", detalle };
    }
    return null;
  }

  /** Cierra el medio con su causa final de D1: guarda la causa y la publica con el motivo; queda hecho en la cola. */
  private async finalizarMedio(
    item: QueueItem,
    event: HistoryEventV2,
    causa: CausaMedio,
    detalle: DetalleMedio | null,
    fase: FaseMedio,
  ): Promise<void> {
    // La causa se guarda antes de publicarla: si el núcleo no la recibe, el reintento solo vuelve a publicarla.
    const final: FaseMedio = { ...fase, estado: "no_disponible", causa, detalle, reenvioIntentado: true, desde: this.now() };
    this.store.guardarFase(item.id, final);
    await this.publicarFinal(item, event, final);
  }

  /** Publica la causa final ya guardada y deja el medio hecho en la cola. */
  private async publicarFinal(item: QueueItem, event: HistoryEventV2, fase: FaseMedio): Promise<void> {
    await this.postHistory(withMediaPatch(event, { unavailableReason: fase.causa }));
    this.store.completarMedio(item.id, fase);
  }

  /** Descarga de un medio con tiempo límite (ver conLimite). */
  private descargar(message: WAMessage): Promise<Buffer> {
    return conLimite(this.deps.config.mediaDownloadTimeoutMs, "descarga de medio", (signal) =>
      this.deps.net.downloadMedia(message, signal),
    );
  }

  /** True si el mensaje es más antiguo que la ventana de retención (regla desactivada o timestamp desconocido: false). */
  private beyondMediaRetention(raw: WAMessage): boolean {
    const retentionMs = this.deps.config.mediaRetentionMs;
    const seconds = messageSeconds(raw);
    if (retentionMs <= 0 || seconds === null) return false;
    return this.now() - seconds * 1000 > retentionMs;
  }

  /** Pide el reenvío del mensaje al teléfono y espera la versión completa (o null si no llega a tiempo). */
  private async requestResend(raw: WAMessage): Promise<WAMessage | null> {
    const id = raw.key.id;
    if (!id) return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const answer = new Promise<WAMessage | null>((resolve) => {
      timer = setTimeout(() => {
        this.resendWaiters.delete(id);
        resolve(null);
      }, this.deps.config.responseTimeoutMs);
      this.resendWaiters.set(id, (message) => {
        clearTimeout(timer);
        this.resendWaiters.delete(id);
        resolve(message);
      });
    });
    try {
      await conLimite(this.deps.config.mediaDownloadTimeoutMs, "reenvío de medio al teléfono", () =>
        this.deps.net.requestPlaceholderResend(raw.key),
      );
    } catch (error) {
      clearTimeout(timer);
      this.resendWaiters.delete(id);
      throw error;
    }
    return answer;
  }

  private deliverResend(message: WAMessage): void {
    const id = message.key.id;
    if (!id) return;
    const waiter = this.resendWaiters.get(id);
    if (waiter) waiter(message);
  }

  /* ------------------------------------------------------------------ */
  /*  Cola: despacho, reintentos y errores                               */
  /* ------------------------------------------------------------------ */

  /** Reclama y procesa un elemento de los tipos indicados. Usado por los tests. */
  async processOne(kinds: Lane): Promise<Outcome> {
    return this.processBatch(kinds, 1);
  }

  /**
   * Reclama hasta `size` elementos vencidos de los tipos indicados y los procesa a la vez. Un lote de
   * mensajes deja que el CoreClient los envíe en un solo lote HTTP.
   */
  async processBatch(kinds: Lane, size: number, origen?: "realtime"): Promise<Outcome> {
    const now = this.now();
    const items: QueueItem[] = [];
    for (let i = 0; i < size; i += 1) {
      const item = this.store.claim(kinds, now, origen);
      if (!item) break;
      items.push(item);
    }
    if (items.length === 0) return "idle";
    const outcomes = await Promise.all(items.map((item) => this.processClaimed(item)));
    return outcomes.includes("infra") ? "infra" : "processed";
  }

  /**
   * Publica un evento al núcleo con el número del chat (chatAlternateJid) cuando es un @lid y el almacén de
   * mapeos lo conoce. Se resuelve aquí, al publicar, porque el mapeo puede aparecer después de encolar y
   * la consulta es asíncrona. Un evento que ya trae alias (remoteJidAlt) no se toca. Un fallo de consulta
   * deja el evento como antes.
   */
  private async postHistory(event: HistoryEventV2): Promise<void> {
    await this.postHistoryAlCore(event);
    // El núcleo aceptó el mensaje: la infraestructura responde, así que la racha de fallos de los carriles termina.
    this.infra.exito();
    // Ya existe su conversación, y los estados diferidos de ese chat pueden enviarse.
    this.liberarEstadosDiferidos(event.chatJid, event.chatAlternateJid);
    this.liberarEstadosWaDiferidos(event.chatJid, event.chatAlternateJid);
  }

  private async postHistoryAlCore(event: HistoryEventV2): Promise<void> {
    if (!event.chatJid.endsWith(LID_SUFFIX) || event.chatAlternateJid) {
      await this.deps.core.postHistory(event);
      return;
    }
    let pn: string | null;
    try {
      pn = await this.deps.net.resolvePn(event.chatJid);
    } catch {
      pn = null;
    }
    if (!pn || !pn.endsWith(PN_SUFFIX)) {
      await this.deps.core.postHistory(event);
      return;
    }
    // Un @lid sin nombre propio toma el que el número tiene en el almacén de nombres (agenda o pushName), con su rango y marca.
    const nombre = event.chatDisplayName
      ? { texto: event.chatDisplayName, rango: event.chatDisplayNameRango ?? null, marca: event.chatDisplayNameMarca ?? null }
      : this.nombreGuardado(pn);
    await this.deps.core.postHistory({
      ...event,
      chatAlternateJid: pn,
      chatDisplayName: nombre?.texto ?? null,
      chatDisplayNameRango: nombre?.rango ?? null,
      chatDisplayNameMarca: nombre?.marca ?? null,
    });
  }

  private async processClaimed(item: QueueItem): Promise<Outcome> {
    try {
      switch (item.kind) {
        case "message": {
          const payload = JSON.parse(item.payload) as MessagePayload;
          await this.postHistory(payload.event);
          this.store.complete(item.id);
          break;
        }
        case "media":
          await this.mediaStep(item);
          break;
        case "backfill_chat":
          await this.backfillStep(item);
          this.volcarEtapaDeBackfill(item);
          break;
      }
      this.schedulePush();
      return "processed";
    } catch (error) {
      const outcome = await this.handleFailure(item, error);
      if (item.kind === "backfill_chat") this.volcarEtapaDeBackfill(item);
      return outcome;
    }
  }

  /** Tras un paso de backfill (terminado, reprogramado o muerto), vuelca la etapa de su chat si ya no tiene backfill activo. */
  private volcarEtapaDeBackfill(item: QueueItem): void {
    const { chatJid } = JSON.parse(item.payload) as BackfillPayload;
    this.volcarEtapaSiListo(chatJid);
  }

  /** Procesa todo lo vencido sin esperas (para tests). Se detiene ante un fallo de infraestructura. */
  async drain(): Promise<void> {
    const kinds: Lane[] = [["message"], ["media"], ["backfill_chat"]];
    let progressed = true;
    while (progressed) {
      progressed = false;
      for (const lane of kinds) {
        const outcome = await this.processOne(lane);
        if (outcome === "infra") return;
        if (outcome === "processed") progressed = true;
      }
    }
  }

  private async handleFailure(item: QueueItem, error: unknown): Promise<Outcome> {
    const message = errorMessage(error);
    const now = this.now();
    if (esInfra(error)) {
      // Fallo del entorno (red, socket, núcleo caído): el elemento no gasta intento y vuelve cuando venza la ventana
      // compartida, que crece con cada ventana nueva (1 s, 2 s… 60 s). Solo la ventana nueva deja un aviso.
      if (item.kind === "media") this.marcarEnEsperaInfra(item.id, now);
      const { siguienteMs, abreVentana, racha } = this.infra.fallo(now);
      this.store.release(item.id, siguienteMs, message);
      if (abreVentana) {
        this.deps.logger.warn(
          { kind: item.kind, id: item.id, racha, espera_ms: siguienteMs - now, siguiente_intento: new Date(siguienteMs).toISOString(), error: message },
          "history.infra_retry",
        );
      }
      return "infra";
    }

    if (item.kind === "media") return this.fallarMedio(item, message);

    if (item.attempts >= this.deps.config.maxAttempts) {
      this.store.dead(item.id, message);
      if (item.kind === "backfill_chat") {
        const { chatJid } = JSON.parse(item.payload) as BackfillPayload;
        this.markChatState(chatJid, "partial", "error_persistente");
      }
      this.deps.logger.error({ kind: item.kind, id: item.id, attempts: item.attempts, error: message }, "history.dead");
    } else {
      this.store.retryLater(item.id, now + this.backoffFor(item.attempts), message);
      this.deps.logger.warn({ kind: item.kind, id: item.id, attempt: item.attempts, error: message }, "history.retry");
    }
    this.schedulePush();
    return "processed";
  }

  /** Un medio que descargaba y cayó en infraestructura pasa a en_espera_infra, con su hora de inicio (I-F1). */
  private marcarEnEsperaInfra(id: number, now: number): void {
    const fase = this.store.faseDe(id) ?? faseInicial(now);
    // Pedir el reenvío espera al socket en su propio estado; un medio ya cerrado solo falta publicarlo.
    if (fase.estado === "en_espera_infra" || fase.estado === "pidiendo_reenvio" || fase.estado === "no_disponible") return;
    this.store.guardarFase(id, { ...fase, estado: "en_espera_infra", desde: now });
  }

  /**
   * Fallo de red de un medio (no de infraestructura). Reintenta con backoff hasta maxAttempts. Agotados, pide el reenvío
   * una sola vez (I-F2). Si ya se pidió y la versión tampoco baja, la causa final es error_descarga_persistente.
   */
  private async fallarMedio(item: QueueItem, message: string): Promise<Outcome> {
    const now = this.now();
    const fase = this.store.faseDe(item.id) ?? faseInicial(now);
    if (fase.estado === "no_disponible") {
      // La causa ya está guardada: solo falta publicarla. Si el núcleo la rechaza sin cesar, se agotan los intentos.
      if (item.attempts >= this.deps.config.maxAttempts) {
        this.store.dead(item.id, message);
        this.deps.logger.error({ kind: item.kind, id: item.id, attempts: item.attempts, error: message }, "history.dead");
      } else {
        this.store.retryLater(item.id, now + this.backoffFor(item.attempts), message);
      }
    } else if (item.attempts < this.deps.config.maxAttempts) {
      this.store.guardarFase(item.id, { ...fase, estado: "reintento_red", desde: now });
      this.store.retryLater(item.id, now + this.backoffFor(item.attempts), message);
      this.deps.logger.warn({ kind: item.kind, id: item.id, attempt: item.attempts, error: message }, "history.retry");
    } else if (!fase.reenvioIntentado) {
      this.store.guardarFase(item.id, pasarAPidiendo(fase, null, now));
      this.store.retryLater(item.id, now, message);
      this.deps.logger.warn({ kind: item.kind, id: item.id, attempt: item.attempts, error: message }, "history.media_resend");
    } else {
      const { event } = JSON.parse(item.payload) as MediaPayload;
      try {
        await this.finalizarMedio(item, event, "error_descarga_persistente", null, fase);
      } catch (finalError) {
        // La causa ya está guardada: si el núcleo no la recibe, el elemento solo vuelve a publicarla.
        if (esInfra(finalError)) {
          this.store.release(item.id, this.infra.fallo(now).siguienteMs, errorMessage(finalError));
          return "infra";
        }
        this.store.retryLater(item.id, now + this.backoffFor(item.attempts), errorMessage(finalError));
      }
    }
    this.schedulePush();
    return "processed";
  }

  /** Backoff exponencial con jitter ±20 %. `attempt` empieza en 1. */
  backoffFor(attempt: number): number {
    const { backoffBaseMs, backoffMaxMs } = this.deps.config;
    const raw = Math.min(backoffBaseMs * 2 ** Math.max(attempt - 1, 0), backoffMaxMs);
    return Math.round(raw * (0.8 + 0.4 * this.random()));
  }

  /** Pausa aleatoria entre bloques de backfill, en [pauseMinMs, pauseMaxMs]. */
  pauseDelay(): number {
    const { pauseMinMs, pauseMaxMs } = this.deps.config;
    return Math.round(pauseMinMs + (pauseMaxMs - pauseMinMs) * this.random());
  }

  /* ------------------------------------------------------------------ */
  /*  Pausa, control y progreso                                          */
  /* ------------------------------------------------------------------ */

  private readPauseState(): PauseState {
    const raw = this.store.getMeta("pause");
    if (raw === null) return { paused: false, reason: null, auto: false };
    try {
      const parsed = JSON.parse(raw) as Partial<PauseState>;
      return { paused: parsed.paused === true, reason: parsed.reason ?? null, auto: parsed.auto === true };
    } catch {
      return { paused: false, reason: null, auto: false };
    }
  }

  private setPause(next: PauseState): void {
    this.pause = next;
    this.store.setMeta("pause", JSON.stringify(next));
    this.schedulePush();
  }

  private autoPause(reason: string): void {
    this.deps.logger.warn({ reason }, "history.auto_paused");
    this.setPause({ paused: true, reason, auto: true });
  }

  async control(command: HistoryControlCommand): Promise<void> {
    switch (command.action) {
      case "pause":
        this.setPause({ paused: true, reason: null, auto: false });
        break;
      case "resume":
        this.setPause({ paused: false, reason: null, auto: false });
        break;
      case "retry_failed":
        this.store.retryDead(this.now());
        this.store.reopenPartialChats();
        break;
    }
    this.deps.logger.info({ action: command.action }, "history.control");
    this.schedulePush();
  }

  progress(): HistoryProgress {
    const queue = this.store.queueCounts();
    const chats = this.store.chatCounts();
    const started = this.store.getMeta("sync_started") !== null;
    const syncComplete = this.store.getMeta("sync_complete") === "1";
    const queueActive = queue.pending + queue.running;

    let state: HistoryImportState;
    if (this.pause.paused) state = "paused";
    else if (!started || !this.deps.config.enabled) state = "pending";
    else if (!syncComplete || queueActive > 0 || chats.importing > 0) state = "importing";
    else if (chats.partial > 0 || chats.pendienteDeRed > 0) state = "partial";
    else if (queue.dead > 0) state = "failed";
    else state = "complete";

    return {
      state,
      messagesImported: this.store.counter("messages_imported"),
      mediaUploaded: this.store.counter("media_uploaded"),
      mediaUnavailable: this.store.counter("media_unavailable"),
      chatsTotal: chats.total,
      chatsComplete: chats.complete,
      queuePending: queueActive,
      queueDead: queue.dead,
      updatedAt: new Date(this.now()).toISOString(),
    };
  }

  /** Estado completo para el control local (contrato + pausa + recuentos de D71). */
  status(): HistoryStatus {
    const queue = this.store.queueCounts();
    return { ...this.progress(), ...this.pause, queueSinHora: queue.sin_hora, incidenciasHoraInvalida: this.incidenciasHoraInvalida() };
  }

  /**
   * Publica progreso y estados de chat al núcleo. Hay una sola publicación en vuelo: una llamada que llega mientras
   * otra está en curso no lanza peticiones en paralelo, marca un cambio pendiente y la publicación se repite una vez
   * al terminar. Así todas las llamadas de ese intervalo se agrupan en una sola repetición. Sin esto, el intervalo de
   * 15 s y cada elemento procesado lanzaban publicaciones solapadas que reenviaban la misma lista de estados.
   * Devuelve la promesa de la publicación en curso (incluida su repetición, si la hay).
   */
  pushProgress(): Promise<void> {
    this.pushPending = true;
    this.pushInFlight ??= this.runPushes();
    return this.pushInFlight;
  }

  private async runPushes(): Promise<void> {
    try {
      while (this.pushPending) {
        this.pushPending = false;
        await this.publishOnce();
      }
    } finally {
      this.pushInFlight = null;
    }
  }

  private async publishOnce(): Promise<void> {
    const ahora = this.now();
    // Tras un fallo, la publicación espera a que venza su ventana: no se vuelve a llamar al núcleo antes.
    const espera = this.publicacion.esperaMs(ahora);
    if (espera > 0) {
      this.programarPublicacion(espera);
      return;
    }
    const progreso = this.progress();
    // La hora de la publicación no cuenta como cambio: sin ella, dos progresos iguales parecerían distintos.
    const clave = JSON.stringify({ ...progreso, updatedAt: undefined });
    const instante = this.instantePublicacionProgreso(clave, progreso.state);
    if (instante > ahora) {
      // Igual que el último, o cambio demasiado reciente: se publica cuando toque, sin repetir el envío ahora.
      this.programarPublicacion(instante - ahora);
    } else {
      try {
        const response = await this.deps.core.postProgress(progreso);
        this.ultimoProgreso = { clave, enMs: ahora, estado: progreso.state };
        this.publicacion.exito();
        // Sin esto, "Reanudar" llegaba a la app pero nunca se aplicaba en el gateway.
        const action = response?.control;
        if (action === "pause" || action === "resume" || action === "retry_failed") {
          await this.control({ action });
        }
      } catch (error) {
        const { siguienteMs, racha } = this.publicacion.fallo(ahora);
        this.deps.logger.warn(
          { error: errorMessage(error), racha, espera_ms: siguienteMs - ahora, siguiente_intento: new Date(siguienteMs).toISOString() },
          "history.progress_post_failed",
        );
        this.programarPublicacion(siguienteMs - ahora);
        return;
      }
    }
    await this.flushChatStates();
  }

  /**
   * Instante desde el que el progreso puede publicarse (ver constantes PROGRESO_*). Un cambio de estado (pausa,
   * reanudación, completo…) va al momento; otro cambio, 5 s después del último envío; un progreso igual, 60 s después.
   */
  private instantePublicacionProgreso(clave: string, estado: HistoryImportState): number {
    const ultimo = this.ultimoProgreso;
    if (ultimo === null || ultimo.estado !== estado) return 0;
    if (ultimo.clave === clave) return ultimo.enMs + PROGRESO_LATIDO_MS;
    return ultimo.enMs + PROGRESO_INTERVALO_MIN_MS;
  }

  /**
   * Vuelve a poner en la cola los estados diferidos y los de los chats completos o parciales. Una pasada aplicada es la
   * reintento de los diferidos (si el chat sigue sin conversación, el núcleo lo vuelve a diferir: cuesta un envío por lote
   * de 100 chats) y la resincronización tras un reinicio, cuando la caché de envíos aún está vacía. Un estado igual al
   * último aceptado no se vuelve a enviar (ver tomarLotesDeEstados).
   */
  private reenviarEstadosDeChats(): void {
    for (const [jid, state] of this.chatStateDiferido) {
      this.chatStateDiferido.delete(jid);
      if (!this.chatStateOutbox.has(jid)) this.chatStateOutbox.set(jid, state);
    }
    for (const estado of ["complete", "partial", "pendiente_de_red"] as const) {
      for (const chat of this.store.chatsInState(estado)) this.chatStateOutbox.set(chat.jid, estadoDelNucleo(estado));
    }
    if (this.chatStateOutbox.size > 0) this.schedulePush();
  }

  /** Publicación de progreso con retraso corto para agrupar cambios seguidos. */
  private schedulePush(): void {
    this.programarPublicacion(PUBLICACION_DEBOUNCE_MS);
  }

  /**
   * Pide una publicación dentro de `ms`. Un temporizador ya armado para antes no se toca; uno más tardío se adelanta.
   * Así un cambio de estado no espera a una ventana de reintento que ya no hace falta.
   */
  private programarPublicacion(ms: number): void {
    if (!this.running) return;
    const cuando = this.now() + Math.max(ms, 0);
    if (this.pushDebounce !== null && this.pushDebounceAt <= cuando) return;
    if (this.pushDebounce !== null) clearTimeout(this.pushDebounce);
    this.pushDebounceAt = cuando;
    this.pushDebounce = setTimeout(() => {
      this.pushDebounce = null;
      void this.pushProgress();
    }, Math.max(ms, 0));
    this.pushDebounce.unref?.();
  }
}
