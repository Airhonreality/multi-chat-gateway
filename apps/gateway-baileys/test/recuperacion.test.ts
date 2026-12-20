import { setImmediate } from "node:timers";
import { describe, expect, it } from "vitest";
import type { HistoryAnchor } from "@agency/contracts";
import { CONTACT, makeHarness, syncBatch, waMessage, BASE_SEGUNDOS_PRUEBA } from "./helpers";

/**
 * Recuperación tras un apagón (U4, D115): pruebas dirigidas con fakeNet. Las anclas inferiores vienen de la base
 * (fakeCore.anclas); la superior, de la captura de mensajes recibidos tras reconectar.
 */

const M600 = "M600";
const M700 = "M700";
const M800 = "M800";
const M900 = "M900";
const M1000 = "M1000";

function mensaje(id: string, segundos: number) {
  return waMessage({ id, seconds: BASE_SEGUNDOS_PRUEBA + segundos, message: { conversation: `n${segundos}` } });
}

/** Ancla inferior de la base para el chat de prueba: último mensaje con id de proveedor en `segundos` (relativos a la base). */
function anclaBase(providerMessageId: string, segundos: number): HistoryAnchor {
  return { chatKey: CONTACT, providerMessageId, occurredAt: new Date((BASE_SEGUNDOS_PRUEBA + segundos) * 1000).toISOString() };
}

/** Responde cada petición ON_DEMAND con la página siguiente de `paginas` (en el orden en que se piden). */
function responderPaginas(h: ReturnType<typeof makeHarness>, paginas: Array<ReturnType<typeof mensaje>[]>) {
  let pagina = 0;
  h.net.fetchOlder.mockImplementation(async () => {
    const sid = `sid-${pagina + 1}`;
    const messages = paginas[pagina] ?? [];
    pagina += 1;
    setImmediate(() => h.service.captureSync(syncBatch({ messages, onDemandSessionId: sid })));
    return sid;
  });
}

/** Tras reconectar, la captura ve el mensaje recibido más antiguo: esa es la ancla superior. */
function reconectarConMensaje(h: ReturnType<typeof makeHarness>, id: string, segundos: number) {
  h.service.noteConnected();
  h.service.captureSync(syncBatch({ messages: [mensaje(id, segundos)], chats: [{ id: CONTACT, name: "Ana" }] }));
}

describe("recuperación tras un apagón (U4)", () => {
  it("(a) un chat sin tráfico tras reconectar queda partial con sin_ancla_superior y nunca complete", async () => {
    const h = makeHarness();
    h.store.ensureChat(CONTACT, "individual", null);
    h.core.anclas.push(anclaBase(M600, 600));

    h.service.noteConnected();
    await h.service.recuperar();

    expect(h.net.fetchOlder).not.toHaveBeenCalled();
    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "partial", motivo: "sin_ancla_superior" });
  });

  it("(b) un recorrido de 2 páginas hasta la ancla inferior cierra con complete y entrega el hueco", async () => {
    const h = makeHarness({ config: { blockSize: 2 } });
    h.core.anclas.push(anclaBase(M600, 600));
    reconectarConMensaje(h, M1000, 1000);
    responderPaginas(h, [
      [mensaje(M900, 900), mensaje(M800, 800)],
      [mensaje(M700, 700), mensaje(M600, 600)],
    ]);

    await h.service.recuperar();
    await h.service.drain();

    expect(h.net.fetchOlder).toHaveBeenCalledTimes(2);
    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "complete", motivo: "completo_segun_whatsapp" });
    expect(h.core.posted.map((e) => e.providerMessageId).sort()).toEqual([M600, M700, M800, M900, M1000].sort());
  });

  it("(c) agotar la profundidad máxima sin llegar a la ancla inferior produce tope_profundidad", async () => {
    const h = makeHarness({ config: { blockSize: 2 }, recuperacion: { profundidadMaxima: 2 } });
    h.core.anclas.push(anclaBase("M100", 100));
    reconectarConMensaje(h, M1000, 1000);
    responderPaginas(h, [
      [mensaje(M900, 900), mensaje(M800, 800)],
      [mensaje(M700, 700), mensaje("M650", 650)],
      [mensaje("M500", 500), mensaje("M400", 400)],
    ]);

    await h.service.recuperar();

    expect(h.net.fetchOlder).toHaveBeenCalledTimes(2);
    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "partial", motivo: "tope_profundidad" });
  });

  it("(d) agotar el presupuesto global produce tope_tiempo", async () => {
    const h = makeHarness({ config: { blockSize: 2 }, recuperacion: { presupuestoMs: 100, profundidadMaxima: 10 } });
    h.core.anclas.push(anclaBase("M100", 100));
    reconectarConMensaje(h, M1000, 1000);
    let pagina = 0;
    const paginas = [
      [mensaje(M900, 900), mensaje(M800, 800)],
      [mensaje(M700, 700), mensaje("M650", 650)],
      [mensaje("M500", 500), mensaje("M400", 400)],
    ];
    h.net.fetchOlder.mockImplementation(async () => {
      // Cada página consume 60 ms del presupuesto de 100 ms.
      h.advance(60);
      const sid = `sid-${pagina + 1}`;
      const messages = paginas[pagina] ?? [];
      pagina += 1;
      setImmediate(() => h.service.captureSync(syncBatch({ messages, onDemandSessionId: sid })));
      return sid;
    });

    await h.service.recuperar();

    expect(h.net.fetchOlder).toHaveBeenCalledTimes(2);
    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "partial", motivo: "tope_tiempo" });
  });

  it("(e) una respuesta vacía produce ancla_inferior_no_encontrada", async () => {
    const h = makeHarness({ config: { blockSize: 2 } });
    h.core.anclas.push(anclaBase(M600, 600));
    reconectarConMensaje(h, M1000, 1000);
    responderPaginas(h, [[]]);

    await h.service.recuperar();

    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "partial", motivo: "ancla_inferior_no_encontrada" });
  });

  it("(f) la conexión cae a mitad: InfraError sin motivo ni intento gastado, y la reanudación cierra el chat", async () => {
    const h = makeHarness({ config: { blockSize: 2 } });
    h.core.anclas.push(anclaBase(M600, 600));
    reconectarConMensaje(h, M1000, 1000);
    let pagina = 0;
    const paginas = [[mensaje(M900, 900), mensaje(M800, 800)], [mensaje(M700, 700), mensaje(M600, 600)]];
    h.net.fetchOlder.mockImplementation(async () => {
      const sid = `sid-${pagina + 1}`;
      const messages = paginas[pagina] ?? [];
      pagina += 1;
      // La primera página llega; la conexión cae antes de pedir la segunda.
      if (pagina === 1) h.net.isConnected = false;
      setImmediate(() => h.service.captureSync(syncBatch({ messages, onDemandSessionId: sid })));
      return sid;
    });

    await h.service.recuperar();

    // Interrumpida: el chat no recibe motivo ni estado de recuperación; la base no se marca como no recuperable.
    expect(h.net.fetchOlder).toHaveBeenCalledTimes(1);
    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "pending", motivo: null });
    expect(h.store.getMeta("recuperacion_apagon")).toContain('"estado":"interrumpida"');

    // Reconectada la red, la recuperación continúa desde la ancla superior guardada.
    h.net.isConnected = true;
    await h.service.recuperar();
    expect(h.net.fetchOlder).toHaveBeenCalledTimes(2);
    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "complete", motivo: "completo_segun_whatsapp" });
  });

  it("(g) la reconexión no activa la marca de sincronización ni dispara una sincronización completa", () => {
    const h = makeHarness();
    h.store.setMeta("sync_complete", "1");
    h.store.setMeta("sync_started", "123");
    h.store.ensureChat(CONTACT, "individual", null);
    const colaAntes = h.store.queueCounts();

    h.service.noteConnected();

    expect(h.store.getMeta("sync_complete")).toBe("1");
    expect(h.store.getMeta("sync_started")).toBe("123");
    expect(h.store.queueCounts()).toEqual(colaAntes);
    expect(h.net.fetchOlder).not.toHaveBeenCalled();
  });

  it("una página sin respuesta a tiempo produce sin_bloque_on_demand", async () => {
    const h = makeHarness({ config: { blockSize: 2 }, recuperacion: { timeoutPaginaMs: 20 } });
    h.core.anclas.push(anclaBase(M600, 600));
    reconectarConMensaje(h, M1000, 1000);
    // WhatsApp acepta la petición pero no responde.
    h.net.fetchOlder.mockImplementation(async () => "sin-respuesta");

    await h.service.recuperar();

    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "partial", motivo: "sin_bloque_on_demand" });
  });

  it("si la base no responde, la recuperación queda interrumpida y no marca ningún chat", async () => {
    const h = makeHarness();
    h.core.anclas.push(anclaBase(M600, 600));
    h.core.listAnchors.mockImplementationOnce(async () => {
      throw new Error("base caída");
    });
    reconectarConMensaje(h, M1000, 1000);

    await h.service.recuperar();

    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "pending", motivo: null });
    expect(h.store.getMeta("recuperacion_apagon")).toContain('"estado":"interrumpida"');
  });
});
