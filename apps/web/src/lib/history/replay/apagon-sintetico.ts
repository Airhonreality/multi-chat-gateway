/**
 * Arnés de apagón sintético (D118). Prueba la recuperación real del gateway (`Recuperacion`, U4) contra un chat simulado y
 * después compara la base que resulta con la de una pasada sin apagón, por clave natural.
 *
 * Qué simula:
 * - N mensajes de texto en 3 chats, con providerMessageId y hora fijos. Sin medios.
 * - Pasada completa: cada mensaje llega en vivo (un `messages.upsert` por mensaje).
 * - Pasada con apagón: el gateway se desconecta antes de la ventana y se reconecta después de ella. Los mensajes de la
 *   ventana no llegan en vivo. Al reconectar, `Recuperacion` arma la captura, toma como ancla superior el primer mensaje
 *   recibido de cada chat y pide páginas hacia atrás (fetchOlder, ON_DEMAND) hasta la ancla inferior de la base. Cada página
 *   se graba como un `messaging-history.set` con syncType 6, que es lo que el replay ingiere.
 *
 * Qué NO simula: la red de WhatsApp, el socket, la cola de envío ni el servicio del gateway. El tiempo es discreto: los
 * eventos corren en orden de instante y las llamadas a la red responden al instante. La red es `red` (mismo papel que
 * `fakeNet`, apps/gateway-baileys/test/helpers.ts:120-127): no se importa porque ese helper arrastra el servicio entero.
 *
 * Límite: esto no sustituye la prueba R4 con WhatsApp real (teléfono, latencia y envío del usuario).
 */
import { setImmediate } from "node:timers";
import type { HistoryAnchor } from "@agency/contracts";
import {
  MOTIVOS_RECUPERACION,
  Recuperacion,
  type PuertosRecuperacion,
} from "../../../../../gateway-baileys/src/history/recuperacion";
import type { ChatRow } from "../../../../../gateway-baileys/src/history/store";

/** Mensaje de WhatsApp tal como lo devuelve la red (tipo de baileys, sin importarlo: lo fija la interfaz del gateway). */
type WAMessage = Awaited<ReturnType<PuertosRecuperacion["esperarPagina"]>>[number];

export const N_MENSAJES = 60;
export const CHATS = ["573000000001@s.whatsapp.net", "573000000002@s.whatsapp.net", "573000000003@s.whatsapp.net"] as const;
/** 2026-12-18T09:00:00Z en segundos (la misma base que HORA_09 de c1-replay.test.ts). */
const INICIO_SEG = 1_797_584_400;
/** Separación entre mensajes consecutivos, en segundos. Con 10 s, la ventana de 20 mensajes dura 200 s (> 60 s, D116). */
const PASO_SEG = 10;
/** Tamaño de página ON_DEMAND. Con 3 chats y 20 mensajes de ventana, cada chat cabe en una página de 10. */
const TAMANO_PAGINA = 10;
/** Retardo de llegada de un mensaje en vivo respecto de su hora, en segundos. */
const RETARDO_LLEGADA_SEG = 2;
/**
 * Instantes del corte, en segundos respecto de la hora del primer mensaje de la ventana (corte) y del primero posterior
 * (reconexión). El corte cae después de la llegada del último mensaje previo a la ventana (llega a hora-8 s) y antes de la
 * llegada del primero de la ventana (hora+2 s); la reconexión, después de la llegada del último de la ventana (hora-8 s) y
 * antes de la del primero posterior (hora+2 s).
 */
const CORTE_ANTES_SEG = 7;
const REENCUENTRO_ANTES_SEG = 5;

export interface MensajeSintetico {
  jid: string;
  id: string;
  segundos: number;
  texto: string;
}

/** N mensajes en 3 chats, en orden cronológico. Ids y horas fijos: dos llamadas dan lo mismo. */
export function generarMensajes(n = N_MENSAJES): MensajeSintetico[] {
  return Array.from({ length: n }, (_, i) => ({
    jid: CHATS[i % CHATS.length]!,
    id: `SINT-${String(i).padStart(3, "0")}`,
    segundos: INICIO_SEG + PASO_SEG * i,
    texto: `mensaje ${i}`,
  }));
}

function waDe(m: MensajeSintetico): WAMessage {
  return {
    key: { remoteJid: m.jid, fromMe: false, id: m.id },
    message: { conversation: m.texto },
    messageTimestamp: m.segundos,
    pushName: "Contacto",
  } as unknown as WAMessage;
}

interface RegistroCaptura {
  /** Instante de recepción en ms (determina el orden de la captura). */
  ms: number;
  event: "messages.upsert" | "messaging-history.set";
  payload: unknown;
}

function lineasDe(registros: RegistroCaptura[]): string[] {
  const ordenados = [...registros].sort((a, b) => a.ms - b.ms);
  return ordenados.map((r, i) => JSON.stringify({ seq: i + 1, ts: new Date(r.ms).toISOString(), event: r.event, payload: r.payload }));
}

/** Captura de la pasada completa: cada mensaje llega en vivo a su hora más el retardo. */
export function capturaCompleta(mensajes: readonly MensajeSintetico[]): string[] {
  return lineasDe(
    mensajes.map((m) => ({
      ms: (m.segundos + RETARDO_LLEGADA_SEG) * 1000,
      event: "messages.upsert",
      payload: { type: "notify", messages: [waDe(m)] },
    })),
  );
}

/** Fallo inyectado en la recuperación. `omitir` quita un mensaje de la ventana de una página sin que el gateway lo vea. */
export type FalloApagon = { tipo: "omitir"; id: string } | { tipo: "timeout"; jid: string };

export interface EscenarioApagon {
  mensajes: readonly MensajeSintetico[];
  /** Índices [desde, hasta) de los mensajes que el gateway no recibe en vivo. */
  ventana: readonly [number, number];
  fallo?: FalloApagon;
}

export interface HuecoRecuperacion {
  chatJid: string;
  providerMessageId: string;
  /** Motivo de la lista cerrada que explica el hueco, o null si no hay motivo (incumple R5). */
  motivo: string | null;
}

export interface InformeApagon {
  /** Captura de la pasada con apagón, lista para replayLineas. */
  lineas: string[];
  cobertura: { mensajesVentana: number; recuperados: number };
  /** Resultado por chat de la recuperación (motivo o "ok"/"tramo_cerrado"/"sin_cambios"). */
  resultadosPorChat: Record<string, string>;
  /** R5: un hueco por mensaje de la ventana que no se recuperó. */
  huecos: HuecoRecuperacion[];
  /** R5: huecos sin motivo. Debe ser 0. */
  huecosSinMotivo: number;
  /** Páginas ON_DEMAND pedidas con fetchOlder. */
  peticiones: number;
}

function claveDeMensaje(jid: string, id: string): string {
  return JSON.stringify({ remoteJid: jid, fromMe: false, id, participant: undefined });
}

/** Ejecuta un apagón sobre los mensajes y devuelve la captura y el informe de R5. Determinista. */
export async function simularApagon(escenario: EscenarioApagon): Promise<InformeApagon> {
  const { mensajes, ventana, fallo } = escenario;
  const [ini, fin] = ventana;
  if (!(0 < ini && ini < fin && fin < mensajes.length)) throw new Error("ventana de apagón inválida");
  const enVentana = (i: number) => i >= ini && i < fin;
  const idsVentana = new Set(mensajes.slice(ini, fin).map((m) => m.id));

  // Reloj discreto y cola de eventos (instante, orden de inserción). `ahora` es el instante del evento en curso.
  let ahora = 0;
  const cola: Array<{ t: number; orden: number; fn: () => void | Promise<void>; cancelado: boolean }> = [];
  let orden = 0;
  const programarEn = (t: number, fn: () => void | Promise<void>) => {
    const ev = { t, orden: (orden += 1), fn, cancelado: false };
    cola.push(ev);
    return () => {
      ev.cancelado = true;
    };
  };
  const sigEvento = () => {
    let mejor = -1;
    for (let i = 0; i < cola.length; i++) {
      const e = cola[i]!;
      if (e.cancelado) continue;
      const m = cola[mejor];
      if (mejor < 0 || e.t < (m?.t ?? Infinity) || (e.t === m?.t && e.orden < (m?.orden ?? 0))) mejor = i;
    }
    if (mejor < 0) return null;
    const [ev] = cola.splice(mejor, 1);
    return ev ?? null;
  };

  // Estado del gateway y de la base simulada.
  const chats = new Map<string, ChatRow>();
  for (const jid of CHATS) {
    chats.set(jid, {
      jid,
      kind: "individual",
      displayName: null,
      displayNameMarca: null,
      oldestKey: null,
      oldestTs: null,
      newestTs: null,
      anclaSuperiorKey: null,
      anclaSuperiorTs: null,
      completoBackfill: true,
      state: "partial",
      motivo: null,
      messagesImported: 0,
      waConversationTs: null,
      huecosNoVerificables: null,
    });
  }
  let conectado = true;
  let estadoGuardado = null as ReturnType<PuertosRecuperacion["leerEstado"]>;
  const recibidosAntesDelCorte: MensajeSintetico[] = [];
  const registrosCaptura: RegistroCaptura[] = [];
  const ingeridos = new Set<string>();
  const paginasPedidas = new Map<string, { jid: string; cursor: number; count: number; primera: boolean }>();
  const chatsConPagina = new Set<string>();
  let peticiones = 0;
  let sesion = 0;
  let omitidoYa = false;

  const puertos: PuertosRecuperacion = {
    now: () => ahora,
    listAnchors: async (): Promise<HistoryAnchor[]> =>
      CHATS.flatMap((jid) => {
        const ultimo = recibidosAntesDelCorte.filter((m) => m.jid === jid).at(-1);
        return ultimo ? [{ chatKey: jid, providerMessageId: ultimo.id, occurredAt: new Date(ultimo.segundos * 1000).toISOString() }] : [];
      }),
    isConnected: () => conectado,
    resolverJid: async (jid) => ({ requestJid: jid, pnJid: null }),
    pedirPagina: async (key, cursorTs, count) => {
      peticiones += 1;
      sesion += 1;
      const id = `sesion-${sesion}`;
      paginasPedidas.set(id, { jid: key.remoteJid ?? "", cursor: cursorTs, count, primera: !chatsConPagina.has(key.remoteJid ?? "") });
      chatsConPagina.add(key.remoteJid ?? "");
      return id;
    },
    esperarPagina: async (sessionId): Promise<WAMessage[]> => {
      const pedida = paginasPedidas.get(sessionId);
      if (!pedida) throw new Error("petición desconocida");
      if (fallo?.tipo === "timeout" && fallo.jid === pedida.jid && pedida.primera) throw new Error("timeout de la página");
      // Página del servidor: mensajes del chat anteriores al cursor, del más reciente al más antiguo.
      const pagina = mensajes
        .filter((m) => m.jid === pedida.jid && m.segundos < pedida.cursor)
        .sort((a, b) => b.segundos - a.segundos)
        .slice(0, pedida.count);
      let entregados = pagina;
      if (fallo?.tipo === "omitir" && !omitidoYa && pagina.some((m) => m.id === fallo.id)) {
        omitidoYa = true;
        entregados = pagina.filter((m) => m.id !== fallo.id);
      }
      registrosCaptura.push({
        ms: ahora + 1_000 * registrosCaptura.length,
        event: "messaging-history.set",
        payload: { syncType: 6, isLatest: false, chats: [], contacts: [], messages: entregados.map(waDe) },
      });
      return entregados.map(waDe);
    },
    ingerir: (message) => {
      ingeridos.add(message.key.id ?? "");
    },
    chats: () => [...chats.values()],
    chat: (jid) => chats.get(jid) ?? null,
    marcar: (jid, state) => {
      const fila = chats.get(jid);
      if (fila) chats.set(jid, { ...fila, state, motivo: null });
    },
    // La etapa del servicio (D142) no forma parte de este arnés: aquí la ingesta cuenta directamente. Sin retención que vigilar.
    retener: () => undefined,
    liberar: () => undefined,
    tieneIncidenciaHora: () => false,
    observarAnclaSuperior: (jid, keyJson, ts) => {
      const fila = chats.get(jid);
      if (!fila) return;
      if (fila.anclaSuperiorTs === null || ts < fila.anclaSuperiorTs) {
        chats.set(jid, { ...fila, anclaSuperiorKey: keyJson, anclaSuperiorTs: ts });
      }
    },
    limpiarAnclasSuperiores: () => {
      for (const [jid, fila] of chats) chats.set(jid, { ...fila, anclaSuperiorKey: null, anclaSuperiorTs: null });
    },
    leerEstado: () => estadoGuardado,
    guardarEstado: (estado) => {
      estadoGuardado = structuredClone(estado);
    },
    programar: (fn, ms) => programarEn(ahora + ms, fn),
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined } as unknown as PuertosRecuperacion["logger"],
  };
  const recuperacion = new Recuperacion(puertos, { tamanoPagina: TAMANO_PAGINA });

  // Arranque del proceso: primera conexión (arma la recuperación, como en el gateway real). Su recuperación no tiene anclas
  // inferiores y termina sin ingerir nada; el informe final es el de la recuperación del apagón.
  programarEn((mensajes[0]!.segundos - 1) * 1000, () => recuperacion.alConectar());
  // Mensajes en vivo: los de fuera de la ventana llegan y se graban; los de la ventana no llegan (gateway apagado).
  mensajes.forEach((m, i) => {
    const llegada = (m.segundos + RETARDO_LLEGADA_SEG) * 1000;
    const enCorte = enVentana(i);
    programarEn(llegada, () => {
      if (enCorte) return;
      if (conectado) {
        ingeridos.add(m.id);
        registrosCaptura.push({ ms: llegada, event: "messages.upsert", payload: { type: "notify", messages: [waDe(m)] } });
      }
      if (i < ini) recibidosAntesDelCorte.push(m);
      recuperacion.observarRecibido(m.jid, claveDeMensaje(m.jid, m.id), m.segundos);
    });
  });
  // Corte y reconexión. El corte dura más de VENTANA_RECONEXION_MS, así que la reconexión arma la recuperación (D116).
  programarEn((mensajes[ini]!.segundos - CORTE_ANTES_SEG) * 1000, () => {
    conectado = false;
    recuperacion.alDesconectar();
  });
  programarEn((mensajes[fin]!.segundos - REENCUENTRO_ANTES_SEG) * 1000, () => {
    conectado = true;
    recuperacion.alConectar();
  });

  // Ejecuta la cola hasta vaciarla. Tras cada evento deja correr las tareas pendientes (la recuperación es asíncrona).
  for (let ev = sigEvento(); ev; ev = sigEvento()) {
    ahora = ev.t;
    await ev.fn();
    await new Promise<void>((resolver) => setImmediate(resolver));
  }

  const resultadosPorChat = { ...(estadoGuardado?.resultados ?? {}) };
  const huecos: HuecoRecuperacion[] = mensajes
    .slice(ini, fin)
    .filter((m) => !ingeridos.has(m.id))
    .map((m) => {
      const resultado = resultadosPorChat[m.jid];
      const motivo = resultado !== undefined && (MOTIVOS_RECUPERACION as readonly string[]).includes(resultado) ? resultado : null;
      return { chatJid: m.jid, providerMessageId: m.id, motivo };
    });
  const recuperados = [...idsVentana].filter((id) => ingeridos.has(id)).length;

  return {
    lineas: lineasDe(registrosCaptura),
    cobertura: { mensajesVentana: idsVentana.size, recuperados },
    resultadosPorChat,
    huecos,
    huecosSinMotivo: huecos.filter((h) => h.motivo === null).length,
    peticiones,
  };
}
