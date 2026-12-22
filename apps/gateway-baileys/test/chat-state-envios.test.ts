import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreClient } from "../src/protocol";
import { HistoryService } from "../src/history/service";
import { HistoryStore } from "../src/history/store";
import { CHANNEL, ORG, TEST_CONFIG, fakeNet, fakeUploader, silentLogger, syncBatch, waMessage } from "./helpers";

/*
 * Medición de envíos de estado de importación (causa 2 de la memoria). El núcleo se simula en el HTTP (fetch), con el
 * cliente real del gateway: se cuenta cada POST que sale a /api/gateway/history/chat-state, igual con el código anterior
 * y con el nuevo.
 *
 * Escenario (900 chats). 300 ya tienen conversación en el núcleo y 600 no.
 *  R1 primera sincronización sin mensajes (todos quedan parciales sin ancla).
 *  R2 resincronización idéntica (no cambia ningún estado real).
 *  R3 pasada de reconciliación aplicada (reenvía los estados guardados).
 *  R4 otra resincronización idéntica.
 *  R5 los 750 chats con mensajes (600 desconocidos y 150 conocidos) terminan su recorrido y quedan completos.
 *  R6 la mitad de esos 750 cambia a parcial (hora inválida). R7 esos mismos vuelven a completo.
 * Así hay chats que cambian varias veces y pasadas sin cambio real.
 *
 * El fin de recorrido (R5 a R7) se simula llamando al cambio de estado que usa `cerrarRecorrido`, porque el simulador de
 * red no responde al recorrido hacia atrás (`fetchOlder`).
 */

/** Número de chats del escenario. */
const TOTAL_CHATS = 900;
/** Línea base: POST a /api/gateway/history/chat-state medidos en d276354 con este escenario de 900 chats (3450). */
const LINEA_BASE_POSTS = 3450;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const jid = (i: number) => `5215520${String(i).padStart(6, "0")}@s.whatsapp.net`;

interface Medicion {
  postsChatState: number;
  entradasChatState: number;
  porChat: Map<string, number>;
  postsEventos: number;
}

/** Núcleo simulado: un chat tiene conversación si está en `conocidos` (la crea el primer mensaje que llega). */
function nucleoSimulado(conocidos: Set<string>): Medicion {
  const medicion: Medicion = { postsChatState: 0, entradasChatState: 0, porChat: new Map(), postsEventos: 0 };
  const json = (cuerpo: unknown, status = 200) =>
    new Response(JSON.stringify(cuerpo), { status, headers: { "content-type": "application/json" } });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const ruta = new URL(url).pathname;
      const cuerpo = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      if (ruta === "/api/gateway/history/chat-state") {
        medicion.postsChatState += 1;
        if (Array.isArray(cuerpo.chats)) {
          const entradas = cuerpo.chats as Array<{ chatJid: string }>;
          medicion.entradasChatState += entradas.length;
          for (const e of entradas) medicion.porChat.set(e.chatJid, (medicion.porChat.get(e.chatJid) ?? 0) + 1);
          return json({
            results: entradas.map((e) =>
              conocidos.has(e.chatJid)
                ? { chatJid: e.chatJid, updated: true }
                : { chatJid: e.chatJid, updated: false, motivo: "sin_conversacion" },
            ),
          });
        }
        const { chatJid } = cuerpo as { chatJid: string };
        medicion.entradasChatState += 1;
        medicion.porChat.set(chatJid, (medicion.porChat.get(chatJid) ?? 0) + 1);
        return conocidos.has(chatJid) ? json({ updated: true }) : json({ updated: false, motivo: "sin_conversacion" });
      }
      if (ruta === "/api/gateway/events") {
        medicion.postsEventos += 1;
        const eventos = (cuerpo.events ?? []) as Array<{ chatJid: string; chatAlternateJid?: string | null }>;
        for (const e of eventos) {
          conocidos.add(e.chatJid);
          if (e.chatAlternateJid) conocidos.add(e.chatAlternateJid);
        }
        return json({ results: eventos.map(() => ({ ok: true })) });
      }
      if (ruta === "/api/gateway/history/progress") return json({});
      // Verificación y anclas no se simulan: la reconciliación las trata como fallo de red y no lanza.
      return json({ error: "no simulado" }, 500);
    }),
  );
  return medicion;
}

function servicio(core: CoreClient): { service: HistoryService; store: HistoryStore } {
  let reloj = 1_750_000_000_000;
  const store = new HistoryStore(":memory:");
  const service = new HistoryService({
    store,
    core,
    net: fakeNet(),
    uploader: fakeUploader(),
    config: { ...TEST_CONFIG },
    organizationId: ORG,
    channelId: CHANNEL,
    logger: silentLogger() as ReturnType<typeof silentLogger>,
    now: () => reloj,
    sleep: async () => undefined,
    random: () => 0.5,
    progressIntervalMs: 1_000_000,
  });
  return { service, store };
}

/**
 * Espera el trabajo avanzando el reloj falso: el lote de eventos del cliente espera 250 ms por envío y, en tiempo real,
 * cada chat con mensajes tardaría ese tiempo. Así la medición es rápida y no cambia el número de peticiones.
 */
async function conRelojAvanzando<T>(trabajo: () => Promise<T>): Promise<T> {
  let fin = false;
  const promesa = trabajo().finally(() => {
    fin = true;
  });
  while (!fin) await vi.advanceTimersByTimeAsync(250);
  return promesa;
}

describe("envíos de estado de importación por chat (900 chats)", () => {
  it("cuenta los POST a /api/gateway/history/chat-state en el escenario de cambios", async () => {
    vi.useFakeTimers();
    const conocidos = new Set<string>();
    for (let i = 0; i < TOTAL_CHATS; i += 1) if (i % 3 === 0) conocidos.add(jid(i));
    const medicion = nucleoSimulado(conocidos);
    const { service: s, store } = servicio(new CoreClient("http://nucleo.test", "gw-medicion", "secreto"));
    const chats = Array.from({ length: TOTAL_CHATS }, (_, i) => ({ id: jid(i), name: `Chat ${i}` }));
    const fases: Record<string, { posts: number; entradas: number }> = {};
    const fase = (nombre: string) => {
      fases[nombre] = { posts: medicion.postsChatState, entradas: medicion.entradasChatState };
    };
    const pasada = async () => {
      await conRelojAvanzando(() => s.drain());
      await conRelojAvanzando(() => s.pushProgress());
    };
    // Fin del recorrido de un chat: el mismo cambio de estado que hace cerrarRecorrido.
    const cerrarRecorrido = (chatJid: string, estado: "complete" | "partial", motivo: string) =>
      (s as unknown as { markChatState(j: string, e: "complete" | "partial", m: string): void }).markChatState(chatJid, estado, motivo);

    // R1: primera sincronización de los chats, sin mensajes.
    s.captureSync(syncBatch({ messages: [], chats, isLatest: true }));
    await pasada();
    fase("R1");
    // R2: resincronización idéntica.
    s.captureSync(syncBatch({ messages: [], chats, isLatest: true }));
    await pasada();
    fase("R2");
    // R3: pasada de reconciliación aplicada.
    await conRelojAvanzando(() => s.reconcile("apply"));
    await conRelojAvanzando(() => s.pushProgress());
    fase("R3");
    // R4: otra resincronización idéntica.
    s.captureSync(syncBatch({ messages: [], chats, isLatest: true }));
    await pasada();
    fase("R4");
    // R5: los chats con mensajes reciben mensajes y terminan su recorrido completos.
    const conMensajes = Array.from({ length: TOTAL_CHATS }, (_, i) => i).filter((i) => i % 3 !== 0 || i % 6 === 0);
    const mensajes = conMensajes.map((i) => waMessage({ id: `M${i}`, jid: jid(i), message: { conversation: "hola" } }));
    s.captureSync(syncBatch({ messages: mensajes, chats, isLatest: true }));
    await pasada();
    for (const i of conMensajes) cerrarRecorrido(jid(i), "complete", "completo_segun_whatsapp");
    await conRelojAvanzando(() => s.pushProgress());
    fase("R5");
    // R6: la mitad cambia a parcial (hora inválida). R7: vuelve a completo.
    const mitad = conMensajes.filter((i) => i % 2 === 0);
    for (const i of mitad) cerrarRecorrido(jid(i), "partial", "hora_invalida");
    await conRelojAvanzando(() => s.pushProgress());
    fase("R6");
    for (const i of mitad) cerrarRecorrido(jid(i), "complete", "completo_segun_whatsapp");
    await conRelojAvanzando(() => s.pushProgress());
    fase("R7");

    const estadosFinales: Record<string, number> = {};
    for (const st of ["pending", "complete", "partial"] as const) estadosFinales[st] = store.chatsInState(st).length;
    console.info(
      "MEDICION_ENVIOS " +
        JSON.stringify({
          chats: medicion.porChat.size,
          fases,
          estadosFinales,
          postsChatState: medicion.postsChatState,
          entradasChatState: medicion.entradasChatState,
          maxEnviosPorChat: Math.max(0, ...medicion.porChat.values()),
          postsEventos: medicion.postsEventos,
        }),
    );
    expect(medicion.porChat.size).toBeGreaterThan(0);
    if (LINEA_BASE_POSTS > 0) expect(medicion.postsChatState * 50).toBeLessThanOrEqual(LINEA_BASE_POSTS);
  }, 120_000);
});
