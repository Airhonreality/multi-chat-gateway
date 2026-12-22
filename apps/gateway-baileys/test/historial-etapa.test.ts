import type { WAMessage } from "@whiskeysockets/baileys";
import { describe, expect, it } from "vitest";
import { HistoryService } from "../src/history/service";
import { HistoryStore } from "../src/history/store";
import { BASE_SEGUNDOS_PRUEBA, CHANNEL, CONTACT, Harness, ORG, TEST_CONFIG, makeHarness, silentLogger, syncBatch, waMessage } from "./helpers";

/* Entrega ordenada del historial por chat (D142). Baileys pagina hacia atrás: cada página trae mensajes más antiguos que
 * la anterior. El gateway retiene las páginas de un chat en su etapa y las entrega al núcleo cuando el chat termina, en
 * orden ascendente, para que cada mensaje se añada al final y el núcleo no renumere. */

const PAGINA = 50;
const AHORA = 1_750_000_000_000;
const ANCLA_ID = "ANCLA";

/** Mensaje entrante de texto en la posición `k` (segundos relativos a la base de prueba). */
function entrante(id: string, k: number): WAMessage {
  return waMessage({ id, seconds: BASE_SEGUNDOS_PRUEBA + k, message: { conversation: "hola" } });
}

/** Páginas tal como llegan de Baileys: la primera es la más reciente, y dentro de cada página el orden es descendente. */
function paginasDescendentes(total: number): WAMessage[][] {
  const paginas: WAMessage[][] = [];
  for (let hasta = total; hasta >= 1; hasta -= PAGINA) {
    const desde = Math.max(1, hasta - PAGINA + 1);
    const pagina: WAMessage[] = [];
    for (let k = hasta; k >= desde; k -= 1) pagina.push(entrante(`M${k}`, k));
    paginas.push(pagina);
  }
  return paginas;
}

/** Número de `M<k>` de un evento entregado al núcleo. */
function ordinal(providerMessageId: string): number {
  return Number(providerMessageId.slice(1));
}

/**
 * Responde cada petición de historial con la página `estado.indice`, de forma asíncrona (como la red). Si `estado.falla`
 * coincide con el índice pedido, la petición falla y la página no avanza. Tras agotar las páginas responde vacío (fin).
 */
function servirPaginas(paginas: WAMessage[][], estado: { indice: number; falla?: number | undefined }, servicio: () => HistoryService, h: Harness) {
  h.net.fetchOlder.mockImplementation(async () => {
    if (estado.falla === estado.indice) throw new Error("red caída");
    const sid = `sid-${estado.indice}`;
    const pagina = paginas[estado.indice] ?? [];
    estado.indice += 1;
    setImmediate(() => servicio().captureSync(syncBatch({ messages: pagina, onDemandSessionId: sid })));
    return sid;
  });
}

/** Ancla el chat con un mensaje recibido más reciente que todo el historial: el recorrido arranca desde ahí. */
function anclar(h: Harness, total: number): void {
  h.service.anchorRealtime(entrante(ANCLA_ID, total + 1));
}

/** Números de los mensajes de historial entregados al núcleo, en orden de llegada. */
function llegada(h: Harness): number[] {
  return h.core.posted.filter((e) => e.providerMessageId.startsWith("M")).map((e) => ordinal(e.providerMessageId));
}

describe("entrega ordenada del historial por chat (D142)", () => {
  it("un chat recorrido hacia atrás llega al núcleo completo y de más antiguo a más reciente", async () => {
    const total = 120;
    const h = makeHarness();
    const paginas = paginasDescendentes(total);
    servirPaginas(paginas, { indice: 0 }, () => h.service, h);
    anclar(h, total);

    await h.service.drain();

    expect(llegada(h)).toEqual(Array.from({ length: total }, (_, i) => i + 1));
    expect(h.store.getChat(CONTACT)?.state).toBe("complete");
    expect(h.store.stagedCount(CONTACT)).toBe(0);
  });

  it("nada llega al núcleo mientras el chat no termina; una reanudación tras un corte entrega todo sin duplicar", async () => {
    const total = 120;
    const h = makeHarness();
    const paginas = paginasDescendentes(total);
    const estado = { indice: 0, falla: 2 as number | undefined };
    let servicio = h.service;
    servirPaginas(paginas, estado, () => servicio, h);
    anclar(h, total);

    // Corte: la tercera página falla. Las dos primeras ya están en la etapa, no en el núcleo.
    await h.service.drain();
    expect(h.core.posted.filter((e) => e.providerMessageId.startsWith("M"))).toHaveLength(0);
    expect(h.store.stagedCount(CONTACT)).toBe(100);
    expect(h.store.getChat(CONTACT)?.state).not.toBe("complete");

    // Reinicio: otro servicio sobre la misma base, con la red recuperada y el reloj más allá del reintento.
    estado.falla = undefined;
    servicio = new HistoryService({
      store: h.store,
      core: h.core,
      net: h.net,
      uploader: h.uploader,
      config: TEST_CONFIG,
      organizationId: ORG,
      channelId: CHANNEL,
      logger: silentLogger(),
      now: () => AHORA + 3_600_000,
      sleep: async () => undefined,
      random: () => 0.5,
      progressIntervalMs: 1_000_000,
    });
    await servicio.drain();

    const numeros = llegada(h);
    expect(numeros).toEqual(Array.from({ length: total }, (_, i) => i + 1));
    expect(new Set(numeros).size).toBe(total);
    expect(h.store.getChat(CONTACT)?.state).toBe("complete");
    expect(h.store.stagedCount(CONTACT)).toBe(0);
  });

  it("con un tope por chat pequeño, el volcado por bloques conserva todos los mensajes sin duplicar", async () => {
    const total = 120;
    const h = makeHarness({ config: { stageMaxPerChat: 30 } });
    servirPaginas(paginasDescendentes(total), { indice: 0 }, () => h.service, h);
    anclar(h, total);

    await h.service.drain();

    const numeros = llegada(h);
    expect([...numeros].sort((a, b) => a - b)).toEqual(Array.from({ length: total }, (_, i) => i + 1));
    expect(new Set(numeros).size).toBe(total);
  });

  it("un lote de sincronización llega ordenado por hora aunque venga desordenado", async () => {
    const h = makeHarness();

    h.service.captureSync(syncBatch({ messages: [entrante("M3", 3), entrante("M1", 1), entrante("M2", 2)], isLatest: true }));
    await h.service.drain();

    expect(llegada(h)).toEqual([1, 2, 3]);
  });
});

describe("etapa del historial en el almacén (D142)", () => {
  const evento = { event: {} };

  it("volcar una etapa la pasa a la cola en orden de instante y clave, sin tocar otros chats", () => {
    const store = new HistoryStore(":memory:");
    store.stage(CONTACT, "k3", 3_000, "M3", "message", evento, 1);
    store.stage(CONTACT, "k1", 1_000, "M1", "message", evento, 1);
    store.stage(CONTACT, "k2", 2_000, "M2", "message", evento, 1);
    store.stage("otro@s.whatsapp.net", "x1", 500, "X1", "message", evento, 1);

    expect(store.flushStage(CONTACT, 100)).toBe(3);

    const orden: string[] = [];
    for (let item = store.claim(["message"], 100); item; item = store.claim(["message"], 100)) orden.push(item.naturalKey);
    expect(orden).toEqual(["k1", "k2", "k3"]);
    expect(store.stagedCount(CONTACT)).toBe(0);
    expect(store.stagedCount("otro@s.whatsapp.net")).toBe(1);
  });

  it("una etapa que se repite o que ya está en la cola no duplica nada", () => {
    const store = new HistoryStore(":memory:");
    expect(store.stage(CONTACT, "k1", 1_000, "M1", "message", evento, 1)).toBe(true);
    expect(store.stage(CONTACT, "k1", 1_000, "M1", "message", evento, 1)).toBe(false);
    expect(store.flushStage(CONTACT, 100)).toBe(1);
    // Una reanudación vuelve a guardar la misma página: la cola ya tiene el elemento, así que no entra de nuevo.
    expect(store.stage(CONTACT, "k1", 1_000, "M1", "message", evento, 1)).toBe(false);
    expect(store.flushStage(CONTACT, 200)).toBe(0);
  });

  it("un chat con backfill pendiente o en curso no es volcable; uno sin backfill sí", () => {
    const store = new HistoryStore(":memory:");
    store.stage(CONTACT, "k1", 1_000, "M1", "message", evento, 1);
    store.stage("otro@s.whatsapp.net", "x1", 500, "X1", "message", evento, 1);
    store.enqueue("backfill_chat", `backfill|${CONTACT}`, { chatJid: CONTACT }, 1);

    expect(store.backfillActivo(CONTACT)).toBe(true);
    expect(store.stagedChatsListos()).toEqual(["otro@s.whatsapp.net"]);
  });

  it("un volcado de muchas filas conserva el orden entre bloques de lectura", () => {
    const store = new HistoryStore(":memory:");
    const total = 1_234;
    // Insertadas en orden inverso: el volcado debe devolverlas ascendentes aunque el bloque de lectura sea de 500.
    for (let k = total; k >= 1; k -= 1) store.stage(CONTACT, `k${k}`, k * 1_000, `M${k}`, "message", evento, 1);

    expect(store.flushStage(CONTACT, 100)).toBe(total);

    const orden: number[] = [];
    for (let item = store.claim(["message"], 100); item; item = store.claim(["message"], 100)) orden.push(Number(item.naturalKey.slice(1)));
    expect(orden).toEqual(Array.from({ length: total }, (_, i) => i + 1));
  });
});

describe("recuperación tras un apagón: la etapa del chat no se vuelca entre páginas (D142)", () => {
  it("un barrido entre dos páginas de recuperación no rompe el orden ascendente", async () => {
    const h = makeHarness({ config: { blockSize: 2 } });
    // Ancla inferior de la base (M600) y ancla superior tras reconectar (M1000): el tramo recorre 900, 800, 700 y 600.
    h.core.anclas.push({ chatKey: CONTACT, providerMessageId: "M600", occurredAt: new Date((BASE_SEGUNDOS_PRUEBA + 600) * 1000).toISOString() });
    h.service.noteConnected();
    h.service.captureSync(syncBatch({ messages: [entrante("M1000", 1000)], chats: [{ id: CONTACT, name: "Ana" }] }));
    h.store.setChatState(CONTACT, "complete", "completo_segun_whatsapp");
    const paginas = [
      [entrante("M900", 900), entrante("M800", 800)],
      [entrante("M700", 700), entrante("M600", 600)],
    ];
    let pagina = 0;
    h.net.fetchOlder.mockImplementation(async () => {
      // Entre la página 1 y la 2 cae un barrido de la etapa (lo que hace cada minuto o al terminar la sincronización).
      if (pagina === 1) (h.service as unknown as { volcarEtapasListas(): void }).volcarEtapasListas();
      const sid = `sid-${pagina + 1}`;
      const messages = paginas[pagina] ?? [];
      pagina += 1;
      setImmediate(() => h.service.captureSync(syncBatch({ messages, onDemandSessionId: sid })));
      return sid;
    });

    await h.service.recuperar();
    await h.service.drain();

    expect(llegada(h).filter((n) => n !== 1000)).toEqual([600, 700, 800, 900]);
    expect(h.store.stagedCount(CONTACT)).toBe(0);
  });
});

describe("contador de importados: un mensaje cuenta una vez aunque llegue por historial y por tiempo real (D142)", () => {
  function propio(id: string, k: number) {
    return waMessage({ id, fromMe: true, seconds: BASE_SEGUNDOS_PRUEBA + k, message: { conversation: "yo" } });
  }

  it("historial primero y tiempo real después: el mensaje suma una sola vez", () => {
    const h = makeHarness();
    h.store.ensureChat(CONTACT, "individual", null);
    h.service.captureSync(syncBatch({ messages: [propio("PROPIO-1", 1)], onDemandSessionId: "sid-x" }));

    h.service.captureRealtime(propio("PROPIO-1", 1));

    expect(h.store.getChat(CONTACT)?.messagesImported).toBe(1);
  });

  it("tiempo real primero y después la página de historial que lo trae: el mensaje suma una sola vez", () => {
    const h = makeHarness();
    h.store.ensureChat(CONTACT, "individual", null);
    h.service.captureRealtime(propio("PROPIO-1", 1));

    h.service.captureSync(syncBatch({ messages: [propio("PROPIO-1", 1)], onDemandSessionId: "sid-x" }));

    expect(h.store.getChat(CONTACT)?.messagesImported).toBe(1);
  });
});

