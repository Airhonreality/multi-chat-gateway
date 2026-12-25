/**
 * Recuperación manual de una ventana de fechas (disparador bajo demanda, U4).
 *
 * Caso de uso: "faltan mensajes de un chat entre dos fechas". Para cada chat que tiene mensajes en la base desde el fin de
 * la ventana (su ancla superior: el mensaje más antiguo posterior al rango, que devuelve la base), se recorre hacia atrás
 * con el mismo mecanismo que la recuperación tras un apagón (emparejamiento D38, petición ON_DEMAND y espera de la página)
 * hasta pasar el inicio de la ventana. Solo entran en el gateway los mensajes dentro de [desde, fin): cada uno por la
 * ingesta normal del servicio. La deduplicación es doble: por clave natural en la cola y la etapa del gateway, y por
 * (canal, id de proveedor) en la base.
 *
 * A diferencia de la recuperación tras un apagón, este disparador no cambia el estado de ningún chat (ni complete ni
 * partial) ni guarda estado persistente: el resultado es el informe que devuelve.
 *
 * Fechas: `desde` y `hasta` son días de Bogotá (UTC-5, sin horario de verano), ambos incluidos. La ventana es
 * [inicio de `desde`, inicio del día siguiente a `hasta`).
 *
 * Límites: `maxIntentosPorChat` páginas pedidas y `maxPorChat` mensajes recibidos por chat, y `presupuestoMs` para toda la
 * ejecución. Un chat sin ancla no se intenta: se informa con motivo sin_ancla.
 *
 * Estados por chat:
 *   recuperado     la ventana queda cubierta. Motivos: ventana_cubierta (WhatsApp ya dio mensajes anteriores a `desde`) o
 *                  sin_mas_historial (WhatsApp no tiene más historial anterior).
 *   parcial        se alcanzó un tope (tope_intentos, tope_mensajes, tope_tiempo) o la página no tenía ninguna hora válida.
 *   sin_ancla      el chat no tiene mensajes desde el fin de la ventana. No se pide nada.
 *   sin_respuesta  la página no llegó a tiempo o no se emparejó con su petición (sin_bloque_on_demand, sin_avance). Motivo
 *                  sin_alias_lid: la página trae mensajes con @lid y el almacén de Baileys no conoce el @lid del chat.
 *   error          la conexión se cayó a mitad (motivo: la causa), o fallo interno. Los chats que quedaban se informan
 *                  con motivo no_intentado.
 *   planificado    solo con dryRun: el chat tiene ancla y se recorrería. No se pide nada a WhatsApp.
 */
import { z } from "zod";
import type { WAMessage, WAMessageKey } from "@whiskeysockets/baileys";
import type { HistoryWindowAnchor } from "@agency/contracts";
import type { Logger } from "pino";
import { InfraError } from "../protocol";
import { emparejarPeticiones, type BloqueOnDemand } from "./emparejamiento";
import { messageSeconds } from "./mapper";
import { LID_SUFFIX, maskJid, PN_SUFFIX } from "./identity";
import { idsDeMensaje } from "./recuperacion";

export const VENTANA_DESDE_POR_DEFECTO = "2026-12-11";
export const VENTANA_HASTA_POR_DEFECTO = "2026-12-18";
/** Presupuesto global de una ejecución, en ms (10 min por defecto). */
export const PRESUPUESTO_VENTANA_POR_DEFECTO_MS = 600_000;

const FECHA = /^\d{4}-\d{2}-\d{2}$/;
/** Bogotá no tiene horario de verano: UTC-5 fijo. */
const OFFSET_BOGOTA = "-05:00";
const DIA_MS = 86_400_000;

/** Fecha AAAA-MM-DD que existe en el calendario (rechaza 2026-02-30). */
function fechaExiste(texto: string): boolean {
  if (!FECHA.test(texto)) return false;
  const [anio, mes, dia] = texto.split("-").map(Number) as [number, number, number];
  const fecha = new Date(Date.UTC(anio, mes - 1, dia));
  return fecha.getUTCFullYear() === anio && fecha.getUTCMonth() === mes - 1 && fecha.getUTCDate() === dia;
}

/** Parámetros de la petición (cuerpo JSON de la ruta). Claves desconocidas: error, para no ignorar un typo en silencio. */
export const ParametrosVentana = z
  .object({
    desde: z.string().refine(fechaExiste, "desde: fecha AAAA-MM-DD existente").default(VENTANA_DESDE_POR_DEFECTO),
    hasta: z.string().refine(fechaExiste, "hasta: fecha AAAA-MM-DD existente").default(VENTANA_HASTA_POR_DEFECTO),
    /** JIDs de chats concretos. Tope de 50: el cuerpo de la ruta admite 4 KB. Sin él, se recorren todos los chats. */
    chatIds: z.array(z.string().min(1)).min(1).max(50).optional(),
    maxPorChat: z.number().int().min(1).max(5_000).default(400),
    maxIntentosPorChat: z.number().int().min(1).max(100).default(8),
    dryRun: z.boolean().default(false),
  })
  .strict()
  .refine((p) => p.desde <= p.hasta, "desde no puede ser posterior a hasta");
export type ParametrosVentana = z.infer<typeof ParametrosVentana>;

export interface VentanaBogota {
  /** Inicio de la ventana en ms (inicio del día `desde` en Bogotá). */
  desdeMs: number;
  /** Fin de la ventana en ms, exclusivo (inicio del día siguiente a `hasta`). */
  finMs: number;
  /** Mismos instantes en segundos, la unidad de la marca de WhatsApp. */
  desdeSeg: number;
  finSeg: number;
  desdeIso: string;
  finIso: string;
}

/** Convierte dos días de Bogotá inclusivos en la ventana [inicio de desde, inicio del día siguiente a hasta). */
export function ventanaBogota(desde: string, hasta: string): VentanaBogota {
  if (!fechaExiste(desde) || !fechaExiste(hasta)) throw new Error("fecha inválida: se espera AAAA-MM-DD existente");
  const desdeMs = Date.parse(`${desde}T00:00:00${OFFSET_BOGOTA}`);
  const finMs = Date.parse(`${hasta}T00:00:00${OFFSET_BOGOTA}`) + DIA_MS;
  if (!(desdeMs < finMs)) throw new Error("desde no puede ser posterior a hasta");
  return {
    desdeMs,
    finMs,
    desdeSeg: desdeMs / 1000,
    finSeg: finMs / 1000,
    desdeIso: new Date(desdeMs).toISOString(),
    finIso: new Date(finMs).toISOString(),
  };
}

/** Resultado de ingerir un mensaje en el gateway: nuevo para la cola o la etapa, ya existente, o no importable. */
export type ResultadoIngesta = "nuevo" | "existente" | "omitido";

/** Lo que la recuperación de ventana necesita del servicio. El servicio lo implementa; las pruebas, con fakes. */
export interface PuertosVentana {
  now(): number;
  /** Anclas superiores de la base desde `desdeIso` (instante inclusive). Lanza si la base no responde. */
  listWindowAnchors(desdeIso: string): Promise<HistoryWindowAnchor[]>;
  /** JIDs de los chats que conoce el gateway (sin ancla, también aparecen). */
  chatJids(): string[];
  isConnected(): boolean;
  /** JID con el que se pide el historial y su número, si lo hay (igual que la recuperación tras un apagón). */
  resolverJid(jid: string): Promise<{ requestJid: string; pnJid: string | null }>;
  /** @lid del número, según el almacén de Baileys (búsqueda inversa); null si no se conoce. Solo lectura local. */
  resolverLid(telefono: string): Promise<string | null>;
  /** Número del @lid, según el almacén de Baileys; null si no se conoce. Solo lectura local. */
  resolverPn(lid: string): Promise<string | null>;
  /** Pide una página anterior al cursor. Lanza InfraError si no se puede pedir (conexión, pausa de WhatsApp). */
  pedirPagina(key: WAMessageKey, cursorTs: number, count: number): Promise<string>;
  /** Espera la respuesta de una página. Rechaza si no llega en `timeoutMs`. */
  esperarPagina(sessionId: string, timeoutMs: number): Promise<WAMessage[]>;
  /**
   * Ingesta normal de un mensaje de historial. `chatJid` es el chat que se recupera: la etapa y el contador van por él,
   * aunque el mensaje llegue con el @lid de su número.
   */
  ingerir(message: WAMessage, chatJid: string): ResultadoIngesta;
  /** Retiene la etapa del chat mientras su recorrido corre (D142). */
  retener(jid: string): void;
  /** Libera la retención y vuelca la etapa del chat si ya puede. */
  liberar(jid: string): void;
  logger: Logger;
}

export interface OpcionesVentana {
  /** Mensajes por página (el mismo tamaño de bloque del backfill). */
  tamanoPagina: number;
  /** Tiempo máximo de espera de la respuesta de una página, en ms. */
  timeoutPaginaMs: number;
  /** Presupuesto global de una ejecución, en ms. */
  presupuestoMs: number;
}

export type EstadoChatVentana = "recuperado" | "parcial" | "sin_ancla" | "sin_respuesta" | "error" | "planificado";

export interface InformeChatVentana {
  chatKey: string;
  estado: EstadoChatVentana;
  motivo: string | null;
  /** Instante (ISO 8601) del mensaje ancla superior, o null si el chat no tiene ancla. */
  anclaAt: string | null;
  /** Páginas pedidas a WhatsApp (intentos). */
  paginas: number;
  /** Mensajes que devolvió WhatsApp en las páginas de este chat. */
  recibidos: number;
  /** Mensajes dentro de la ventana que entraron nuevos en el gateway. */
  nuevos: number;
  /** Mensajes dentro de la ventana que el gateway ya tenía (cola o etapa). */
  existentes: number;
  /** Mensajes dentro de la ventana sin hora válida o no importables. */
  omitidos: number;
  /** Mensajes que WhatsApp devolvió fuera de la ventana: no se importan. */
  fueraDeVentana: number;
}

export interface InformeVentana {
  dryRun: boolean;
  desde: string;
  hasta: string;
  inicioIso: string;
  finIso: string;
  chats: InformeChatVentana[];
  totales: { chats: number; porEstado: Record<string, number>; nuevos: number; existentes: number; omitidos: number };
  duracionMs: number;
}

export type CodigoVentanaError = "en_curso" | "socket_no_conectado" | "desactivado" | "base_no_disponible";

/** Fallo de una ejecución que no empieza o no puede leer la base. El código lo traduce la ruta a un estado HTTP. */
export class VentanaError extends Error {
  constructor(
    readonly code: CodigoVentanaError,
    message: string,
  ) {
    super(message);
    this.name = "VentanaError";
  }
}

function informeVacio(chatKey: string, estado: EstadoChatVentana, motivo: string | null, anclaAt: string | null): InformeChatVentana {
  return { chatKey, estado, motivo, anclaAt, paginas: 0, recibidos: 0, nuevos: 0, existentes: 0, omitidos: 0, fueraDeVentana: 0 };
}

/** Clave de un mensaje para pedir la página anterior: el remoteJid es el de la petición (requestJid). */
function claveDePeticion(ancla: HistoryWindowAnchor, requestJid: string): WAMessageKey {
  const participante = requestJid.endsWith("@g.us") && !ancla.fromMe && ancla.senderJid ? ancla.senderJid : null;
  return {
    remoteJid: requestJid,
    fromMe: ancla.fromMe,
    id: ancla.providerMessageId,
    ...(participante !== null ? { participant: participante } : {}),
  };
}

export class RecuperacionVentana {
  private corriendo = false;

  constructor(
    private readonly puertos: PuertosVentana,
    private readonly opciones: OpcionesVentana,
  ) {}

  /** Ejecuta la recuperación. Una segunda petición mientras corre la primera se rechaza (en_curso). */
  async ejecutar(parametros: ParametrosVentana): Promise<InformeVentana> {
    if (this.corriendo) throw new VentanaError("en_curso", "ya hay una recuperación de ventana en curso");
    this.corriendo = true;
    try {
      return await this.correr(parametros);
    } finally {
      this.corriendo = false;
    }
  }

  private async correr(parametros: ParametrosVentana): Promise<InformeVentana> {
    const inicio = this.puertos.now();
    const ventana = ventanaBogota(parametros.desde, parametros.hasta);

    let anclas: HistoryWindowAnchor[];
    try {
      anclas = await this.puertos.listWindowAnchors(ventana.finIso);
    } catch (error) {
      throw new VentanaError("base_no_disponible", `base no disponible: ${String(error)}`);
    }
    const porChat = new Map<string, HistoryWindowAnchor>();
    for (const ancla of anclas) porChat.set(ancla.chatKey, ancla);

    const jids = parametros.chatIds !== undefined ? [...new Set(parametros.chatIds)] : [...new Set([...this.puertos.chatJids(), ...porChat.keys()])];
    if (!parametros.dryRun && !this.puertos.isConnected()) {
      throw new VentanaError("socket_no_conectado", "el socket de WhatsApp no está abierto");
    }

    const chats: InformeChatVentana[] = [];
    let interrupcion: string | null = null;
    for (const jid of jids) {
      const ancla = porChat.get(jid);
      if (ancla === undefined) {
        chats.push(informeVacio(jid, "sin_ancla", "sin_ancla", null));
        continue;
      }
      if (parametros.dryRun) {
        chats.push(informeVacio(jid, "planificado", null, ancla.occurredAt));
        continue;
      }
      if (interrupcion !== null) {
        chats.push(informeVacio(jid, "error", "no_intentado", ancla.occurredAt));
        continue;
      }
      if (this.presupuestoAgotado(inicio)) {
        chats.push(informeVacio(jid, "parcial", "tope_tiempo", ancla.occurredAt));
        continue;
      }
      const { informe, interrumpido } = await this.recuperarChat(jid, ancla, ventana, parametros, inicio);
      if (interrumpido) interrupcion = informe.motivo;
      chats.push(informe);
      this.puertos.logger.info(
        {
          chat: maskJid(jid),
          estado: informe.estado,
          motivo: informe.motivo,
          paginas: informe.paginas,
          recibidos: informe.recibidos,
          nuevos: informe.nuevos,
          existentes: informe.existentes,
        },
        "history.ventana_chat",
      );
    }

    const porEstado: Record<string, number> = {};
    for (const chat of chats) porEstado[chat.estado] = (porEstado[chat.estado] ?? 0) + 1;
    const duracionMs = this.puertos.now() - inicio;
    this.puertos.logger.info({ dryRun: parametros.dryRun, chats: chats.length, porEstado, duracionMs }, "history.ventana_terminada");
    return {
      dryRun: parametros.dryRun,
      desde: parametros.desde,
      hasta: parametros.hasta,
      inicioIso: ventana.desdeIso,
      finIso: ventana.finIso,
      chats,
      totales: {
        chats: chats.length,
        porEstado,
        nuevos: chats.reduce((suma, c) => suma + c.nuevos, 0),
        existentes: chats.reduce((suma, c) => suma + c.existentes, 0),
        omitidos: chats.reduce((suma, c) => suma + c.omitidos, 0),
      },
      duracionMs,
    };
  }

  private presupuestoAgotado(inicio: number): boolean {
    return this.puertos.now() - inicio >= this.opciones.presupuestoMs;
  }

  /**
   * Recorre un chat desde su ancla superior hasta el inicio de la ventana. Una interrupción de la conexión no es un motivo
   * del chat: se devuelve con `interrumpido` para que la ejecución no siga con los chats restantes.
   */
  private async recuperarChat(
    jid: string,
    ancla: HistoryWindowAnchor,
    ventana: VentanaBogota,
    parametros: ParametrosVentana,
    inicio: number,
  ): Promise<{ informe: InformeChatVentana; interrumpido: boolean }> {
    const informe = informeVacio(jid, "recuperado", null, ancla.occurredAt);
    const cerrar = (estado: EstadoChatVentana, motivo: string | null, interrumpido = false) => ({
      informe: { ...informe, estado, motivo },
      interrumpido,
    });

    const cursorInicial = Math.floor(Date.parse(ancla.occurredAt) / 1000);
    if (!Number.isFinite(cursorInicial)) return cerrar("error", "ancla_invalida");

    const { requestJid, pnJid } = await this.puertos.resolverJid(jid).catch(() => ({ requestJid: jid, pnJid: null }));
    // Identificadores del chat (D38, regla 1): el bloque trae sus mensajes con @lid cuando el teléfono lo responde así, y
    // el ancla de la base es el número. Por eso el conjunto incluye el @lid del número si el almacén de Baileys lo conoce.
    const telefonoDelChat = jid.endsWith(PN_SUFFIX) ? jid : pnJid;
    const lidDelChat = jid.endsWith(LID_SUFFIX)
      ? jid
      : telefonoDelChat !== null
        ? await this.puertos.resolverLid(telefonoDelChat).catch(() => null)
        : null;
    const chats = [...new Set([jid, requestJid, pnJid, lidDelChat].filter((id): id is string => id !== null))];
    let cursorKey = claveDePeticion(ancla, requestJid);
    let cursorTs = cursorInicial;

    // Consultas al almacén de un @lid, una vez por chat y por cada @lid de su recorrido.
    const pnPorLid = new Map<string, Promise<string | null>>();
    const pnDeLid = (lid: string): Promise<string | null> => {
      let pn = pnPorLid.get(lid);
      if (pn === undefined) {
        pn = this.puertos.resolverPn(lid).catch(() => null);
        pnPorLid.set(lid, pn);
      }
      return pn;
    };

    this.puertos.retener(jid);
    try {
      for (;;) {
        if (this.presupuestoAgotado(inicio)) return cerrar("parcial", "tope_tiempo");
        if (informe.paginas >= parametros.maxIntentosPorChat) return cerrar("parcial", "tope_intentos");
        const restantes = parametros.maxPorChat - informe.recibidos;
        if (restantes <= 0) return cerrar("parcial", "tope_mensajes");
        if (!this.puertos.isConnected()) return cerrar("error", "socket_no_conectado", true);

        const count = Math.min(this.opciones.tamanoPagina, restantes);
        informe.paginas += 1;
        let sessionId: string;
        let mensajes: WAMessage[];
        try {
          sessionId = await this.puertos.pedirPagina(cursorKey, cursorTs, count);
          mensajes = await this.puertos.esperarPagina(sessionId, this.opciones.timeoutPaginaMs);
        } catch (error) {
          if (error instanceof InfraError) return cerrar("error", error.message, true);
          return cerrar("sin_respuesta", "sin_bloque_on_demand");
        }
        // WhatsApp no devolvió nada: no tiene más historial anterior a este punto.
        if (mensajes.length === 0) return cerrar("recuperado", "sin_mas_historial");

        // Emparejamiento (D38): la página debe ser de este chat y no posterior a la marca del cursor.
        const jidsDe = async (mensaje: WAMessage): Promise<string[]> => {
          const ids = idsDeMensaje(mensaje);
          if (telefonoDelChat === null) return ids;
          // Sentido @lid -> número: un mensaje con el @lid de otro contacto cuenta con su número si el almacén lo conoce.
          const numeros = await Promise.all(
            ids.filter((id) => id.endsWith(LID_SUFFIX) && !chats.includes(id)).map((lid) => pnDeLid(lid)),
          );
          return [...ids, ...numeros.filter((pn): pn is string => pn !== null)];
        };
        const mensajesDeBloque = await Promise.all(
          mensajes.map(async (mensaje) => ({ jids: await jidsDe(mensaje), segundos: messageSeconds(mensaje) })),
        );
        const bloque: BloqueOnDemand = { id: sessionId, mensajes: mensajesDeBloque };
        const [emparejada] = emparejarPeticiones([{ chats, tAncla: cursorTs }], [bloque]);
        if (emparejada?.tipo !== "emparejada") {
          // Sin @lid conocido para el chat, una página con @lid no puede emparejarse: el motivo queda registrado.
          const conLid = mensajes.some((mensaje) => idsDeMensaje(mensaje).some((id) => id.endsWith(LID_SUFFIX)));
          return cerrar("sin_respuesta", lidDelChat === null && conLid ? "sin_alias_lid" : "sin_bloque_on_demand");
        }

        informe.recibidos += mensajes.length;
        let masAntiguo: { mensaje: WAMessage; segundos: number } | null = null;
        for (const mensaje of mensajes) {
          const segundos = messageSeconds(mensaje);
          if (segundos === null) {
            informe.omitidos += 1;
            continue;
          }
          if (masAntiguo === null || segundos < masAntiguo.segundos) masAntiguo = { mensaje, segundos };
          if (segundos < ventana.desdeSeg || segundos >= ventana.finSeg) {
            informe.fueraDeVentana += 1;
            continue;
          }
          this.contar(informe, this.puertos.ingerir(mensaje, jid));
        }

        if (masAntiguo === null) return cerrar("parcial", "hora_invalida");
        // Ya se ha llegado al inicio de la ventana: lo anterior no hace falta.
        if (masAntiguo.segundos < ventana.desdeSeg) return cerrar("recuperado", "ventana_cubierta");
        // Sin avance: WhatsApp devolvió mensajes que no son anteriores al cursor.
        if (masAntiguo.segundos >= cursorTs) return cerrar("sin_respuesta", "sin_avance");
        // Página incompleta: WhatsApp no tiene más historial anterior a este punto.
        if (mensajes.length < count) return cerrar("recuperado", "sin_mas_historial");

        cursorKey = { ...masAntiguo.mensaje.key, remoteJid: requestJid } as WAMessageKey;
        cursorTs = masAntiguo.segundos;
      }
    } catch (error) {
      if (error instanceof InfraError) return cerrar("error", error.message, true);
      throw error;
    } finally {
      this.puertos.liberar(jid);
    }
  }

  private contar(informe: InformeChatVentana, resultado: ResultadoIngesta): void {
    if (resultado === "nuevo") informe.nuevos += 1;
    else if (resultado === "existente") informe.existentes += 1;
    else informe.omitidos += 1;
  }
}
