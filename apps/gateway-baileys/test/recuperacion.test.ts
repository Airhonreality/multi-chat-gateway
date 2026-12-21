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
  // Corregido en D120: un chat sin tráfico tras reconectar no es un hueco. La prueba anterior codificaba la regresión
  // (sin_ancla_superior para cualquier chat sin tráfico, que dejó 0 chats complete tras el reinicio de D119).
  it("(a) un chat sin tráfico tras reconectar conserva su estado y no se marca partial", async () => {
    const h = makeHarness();
    h.store.ensureChat(CONTACT, "individual", null);
    h.core.anclas.push(anclaBase(M600, 600));

    h.service.noteConnected();
    await h.service.recuperar();

    expect(h.net.fetchOlder).not.toHaveBeenCalled();
    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "pending", motivo: null });
  });

  it("(b) un recorrido de 2 páginas hasta la ancla inferior cierra con complete y entrega el hueco", async () => {
    const h = makeHarness({ config: { blockSize: 2 } });
    h.core.anclas.push(anclaBase(M600, 600));
    reconectarConMensaje(h, M1000, 1000);
    // El backfill antiguo del chat ya estaba completo: solo entonces el tramo reciente cerrado da complete (D116).
    h.store.setChatState(CONTACT, "complete", "completo_segun_whatsapp");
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
    h.store.setChatState(CONTACT, "complete", "completo_segun_whatsapp");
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

    // Interrumpida: el chat no recibe motivo de recuperación ni cambia de estado (sigue el del backfill, complete).
    expect(h.net.fetchOlder).toHaveBeenCalledTimes(1);
    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "complete", motivo: "completo_segun_whatsapp" });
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

/** Estado persistido de la recuperación (JSON en la meta). `inicio` es el reloj de la última armada o ejecución. */
function estadoRecuperacion(h: ReturnType<typeof makeHarness>): { estado: string; inicio: number } {
  return JSON.parse(h.store.getMeta("recuperacion_apagon") ?? "{}") as { estado: string; inicio: number };
}

describe("armado en cada reconexión (U4, D116)", () => {
  /** Primera conexión del proceso: la arma y la deja correr. Devuelve el inicio de esa recuperación. */
  async function primeraConexion(h: ReturnType<typeof makeHarness>): Promise<number> {
    h.service.noteConnected();
    await h.service.recuperar();
    return estadoRecuperacion(h).inicio;
  }

  it("(a) una desconexión de 5 minutos sin reiniciar el proceso arma una recuperación nueva", async () => {
    const h = makeHarness();
    const t0 = await primeraConexion(h);

    h.service.noteConnectionClosed();
    h.advance(5 * 60_000);
    h.service.noteConnected();

    expect(estadoRecuperacion(h)).toMatchObject({ estado: "capturando", inicio: t0 + 5 * 60_000 });
    h.service.stop();
  });

  it("(b) una desconexión de 10 segundos no arma nada", async () => {
    const h = makeHarness();
    const t0 = await primeraConexion(h);

    h.service.noteConnectionClosed();
    h.advance(10_000);
    h.service.noteConnected();

    expect(estadoRecuperacion(h)).toMatchObject({ estado: "terminada", inicio: t0 });
    h.service.stop();
  });

  it("(b') una desconexión de exactamente 60 segundos no arma: solo por encima de la ventana", async () => {
    const h = makeHarness();
    const t0 = await primeraConexion(h);

    h.service.noteConnectionClosed();
    h.advance(60_000);
    h.service.noteConnected();

    expect(estadoRecuperacion(h)).toMatchObject({ estado: "terminada", inicio: t0 });
    h.service.stop();
  });

  it("(c) dos reconexiones seguidas, con la captura aún pendiente, no duplican la recuperación", async () => {
    const h = makeHarness();
    await primeraConexion(h);
    const anclasAntes = h.core.listAnchors.mock.calls.length;

    h.service.noteConnectionClosed();
    h.advance(5 * 60_000);
    h.service.noteConnected();
    const armada = estadoRecuperacion(h);

    // Segunda desconexión larga antes de que corra la captura: no se rearma (las anclas de la primera siguen).
    h.service.noteConnectionClosed();
    h.advance(5 * 60_000);
    h.service.noteConnected();
    expect(estadoRecuperacion(h)).toEqual(armada);

    await h.service.recuperar();
    expect(h.core.listAnchors.mock.calls.length - anclasAntes).toBe(1);
    h.service.stop();
  });

  it("(c') cada desconexión larga, una vez terminada la anterior, arma su propia recuperación", async () => {
    const h = makeHarness();
    await primeraConexion(h);
    const anclasAntes = h.core.listAnchors.mock.calls.length;

    h.service.noteConnectionClosed();
    h.advance(5 * 60_000);
    h.service.noteConnected();
    await h.service.recuperar();

    h.service.noteConnectionClosed();
    h.advance(5 * 60_000);
    h.service.noteConnected();
    expect(estadoRecuperacion(h)).toMatchObject({ estado: "capturando" });
    await h.service.recuperar();

    expect(h.core.listAnchors.mock.calls.length - anclasAntes).toBe(2);
    h.service.stop();
  });
});

describe("la recuperación no sobrevalora la completitud (U4, D116)", () => {
  it("(h) un chat partial por backfill antiguo sigue partial aunque el tramo reciente quede cerrado", async () => {
    const h = makeHarness({ config: { blockSize: 2 } });
    h.store.ensureChat(CONTACT, "individual", null);
    h.store.setChatState(CONTACT, "partial", "limite_mensajes");
    h.core.anclas.push(anclaBase(M600, 600));
    reconectarConMensaje(h, M1000, 1000);
    responderPaginas(h, [
      [mensaje(M900, 900), mensaje(M800, 800)],
      [mensaje(M700, 700), mensaje(M600, 600)],
    ]);

    await h.service.recuperar();

    // El tramo reciente se cerró (la ancla inferior está en la página), pero el backfill antiguo no estaba completo.
    const meta = JSON.parse(h.store.getMeta("recuperacion_apagon") ?? "{}") as { resultados: Record<string, string> };
    expect(meta.resultados[CONTACT]).toBe("tramo_cerrado");
    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "partial", motivo: "limite_mensajes", completoBackfill: false });
    h.service.stop();
  });

  it("(i) un chat completo por backfill que la recuperación dejó partial vuelve a complete al cerrar el tramo reciente", async () => {
    const h = makeHarness({ config: { blockSize: 2 } });
    h.store.ensureChat(CONTACT, "individual", null);
    h.store.setChatState(CONTACT, "complete", "completo_segun_whatsapp");
    h.core.anclas.push(anclaBase(M600, 600));
    // Primera conexión del proceso sin tráfico del chat: su backfill antiguo está completo y no hay huecos, así que sigue
    // complete (D120). Antes, la regresión lo dejaba partial con sin_ancla_superior.
    h.service.noteConnected();
    await h.service.recuperar();
    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "complete", motivo: "completo_segun_whatsapp", completoBackfill: true });

    // Desconexión larga y reconexión con tráfico: se arma, se recorre el hueco y el chat vuelve a complete.
    h.service.noteConnectionClosed();
    h.advance(5 * 60_000);
    reconectarConMensaje(h, M1000, 1000);
    responderPaginas(h, [
      [mensaje(M900, 900), mensaje(M800, 800)],
      [mensaje(M700, 700), mensaje(M600, 600)],
    ]);
    await h.service.recuperar();
    await h.service.drain();

    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "complete", motivo: "completo_segun_whatsapp", completoBackfill: true });
    h.service.stop();
  });
});

describe("completitud tras un apagón (D120)", () => {
  it("(a) un chat silencioso con backfill completo queda complete (no hay hueco que recuperar)", async () => {
    const h = makeHarness();
    h.store.ensureChat(CONTACT, "individual", null);
    h.store.setChatState(CONTACT, "complete", "completo_segun_whatsapp");
    h.store.setEstadoRecuperacion(CONTACT, "partial", "sin_ancla_superior");
    h.core.anclas.push(anclaBase(M600, 600));

    h.service.noteConnected();
    await h.service.recuperar();

    expect(h.net.fetchOlder).not.toHaveBeenCalled();
    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "complete", motivo: "completo_segun_whatsapp", completoBackfill: true });
    h.service.stop();
  });

  it("(b) un chat silencioso sin backfill completo conserva su estado, sin tocar su motivo", async () => {
    const h = makeHarness();
    h.store.ensureChat(CONTACT, "individual", null);
    h.store.setChatState(CONTACT, "partial", "limite_mensajes");
    h.core.anclas.push(anclaBase(M600, 600));

    h.service.noteConnected();
    await h.service.recuperar();

    expect(h.net.fetchOlder).not.toHaveBeenCalled();
    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "partial", motivo: "limite_mensajes", completoBackfill: false });
    h.service.stop();
  });

  it("(c) un hueco detectado y no recuperado pasa de complete a partial con un motivo de la lista cerrada", async () => {
    const h = makeHarness();
    h.store.ensureChat(CONTACT, "individual", null);
    h.store.setChatState(CONTACT, "complete", "completo_segun_whatsapp");
    // Hubo tráfico tras reconectar, pero la base no tiene ancla inferior: el hueco no se puede cerrar.
    reconectarConMensaje(h, M1000, 1000);

    await h.service.recuperar();

    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "partial", motivo: "ancla_inferior_no_encontrada", completoBackfill: true });
    h.service.stop();
  });

  it("(d) un hueco recuperado no degrada: el chat con backfill completo vuelve a complete tras el recorrido", async () => {
    const h = makeHarness({ config: { blockSize: 2 } });
    h.store.ensureChat(CONTACT, "individual", null);
    h.store.setChatState(CONTACT, "complete", "completo_segun_whatsapp");
    h.store.setEstadoRecuperacion(CONTACT, "partial", "ancla_inferior_no_encontrada");
    h.core.anclas.push(anclaBase(M600, 600));
    reconectarConMensaje(h, M1000, 1000);
    responderPaginas(h, [
      [mensaje(M900, 900), mensaje(M800, 800)],
      [mensaje(M700, 700), mensaje(M600, 600)],
    ]);

    await h.service.recuperar();
    await h.service.drain();

    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "complete", motivo: "completo_segun_whatsapp", completoBackfill: true });
    h.service.stop();
  });
});
