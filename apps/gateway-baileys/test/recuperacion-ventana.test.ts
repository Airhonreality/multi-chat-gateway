import { setImmediate } from "node:timers";
import { describe, expect, it } from "vitest";
import type { HistoryWindowAnchor } from "@agency/contracts";
import { CONTACT, GROUP, makeHarness, syncBatch, waMessage } from "./helpers";
import { ParametrosVentana, ventanaBogota, VentanaError } from "../src/history/recuperacion-ventana";

/**
 * Recuperación manual de una ventana de fechas (disparador bajo demanda, recuperacion-ventana.ts). Pruebas deterministas
 * con fakeNet y fakeCore: las anclas posteriores al rango vienen de la base (fakeCore.windowAnchors) y las páginas de
 * WhatsApp, de responderPaginas. Ninguna prueba envía nada a WhatsApp.
 */

const VENTANA = ventanaBogota("2026-12-11", "2026-12-18");
const DESDE = VENTANA.desdeSeg;
const FIN = VENTANA.finSeg;
const CONTACT_SIN_ANCLA = "5215500000000@s.whatsapp.net";
const CONTACT_TERCERO = "5215511111111@s.whatsapp.net";

function mensaje(id: string, segundos: number, jid = CONTACT) {
  return waMessage({ id, jid, seconds: segundos, message: { conversation: `texto ${id}` } });
}

/** Ancla posterior al rango: el mensaje más antiguo de la conversación con hora igual o posterior al fin de la ventana. */
function ancla(chatKey: string, providerMessageId: string, segundos: number, extra: Partial<HistoryWindowAnchor> = {}): HistoryWindowAnchor {
  return { chatKey, providerMessageId, occurredAt: new Date(segundos * 1000).toISOString(), fromMe: false, senderJid: null, ...extra };
}

/** Responde cada petición ON_DEMAND con la página siguiente de `paginas`, en el orden en que se piden. */
function responderPaginas(h: ReturnType<typeof makeHarness>, paginas: Array<ReturnType<typeof mensaje>[]>) {
  let pagina = 0;
  h.net.fetchOlder.mockImplementation(async () => {
    const sid = `sid-v-${pagina + 1}`;
    const messages = paginas[pagina] ?? [];
    pagina += 1;
    setImmediate(() => h.service.captureSync(syncBatch({ messages, onDemandSessionId: sid })));
    return sid;
  });
}

function parametros(extra: Record<string, unknown> = {}) {
  return ParametrosVentana.parse({ desde: "2026-12-11", hasta: "2026-12-18", ...extra });
}

describe("ventana ancla de Bogotá", () => {
  it("convierte las fechas inclusivas a [inicio del desde, inicio del día siguiente al hasta) en hora de Bogotá (UTC-5)", () => {
    expect(VENTANA.desdeIso).toBe("2026-12-11T05:00:00.000Z");
    expect(VENTANA.finIso).toBe("2026-12-19T05:00:00.000Z");
  });

  it("rechaza fechas inexistentes y un desde posterior al hasta", () => {
    expect(() => ventanaBogota("2026-02-30", "2026-12-18")).toThrow();
    expect(() => ventanaBogota("2026-12-19", "2026-12-18")).toThrow();
  });
});

describe("parámetros de la recuperación de ventana", () => {
  it("por defecto cubre del 11 al 18 de diciembre de 2026 con tope de 400 mensajes y 8 intentos por chat", () => {
    expect(ParametrosVentana.parse({})).toEqual({
      desde: "2026-12-11",
      hasta: "2026-12-18",
      maxPorChat: 400,
      maxIntentosPorChat: 8,
      dryRun: false,
    });
  });

  it("rechaza claves desconocidas (un error tipográfico no se ignora en silencio)", () => {
    expect(ParametrosVentana.safeParse({ maxPorchat: 3 }).success).toBe(false);
  });
});

describe("recuperación de una ventana (disparador manual)", () => {
  it("(a) hueco en medio: recorre hacia atrás desde la ancla posterior, entrega solo los mensajes de la ventana y para al pasar su inicio", async () => {
    const h = makeHarness({ config: { blockSize: 2 } });
    h.core.windowAnchors.push(ancla(CONTACT, "POST-1", FIN + 7200));
    responderPaginas(h, [
      [mensaje("V-3", FIN - 3600), mensaje("V-2", FIN - 7200)],
      [mensaje("V-1", DESDE + 7200), mensaje("V-0", DESDE + 3600)],
      [mensaje("ANTES", DESDE - 3600)],
    ]);

    const informe = await h.service.recuperarVentana(parametros({ maxPorChat: 100 }));
    await h.service.drain();

    expect(h.net.fetchOlder).toHaveBeenCalledTimes(3);
    expect(h.core.posted.map((e) => e.providerMessageId).sort()).toEqual(["V-0", "V-1", "V-2", "V-3"]);
    expect(informe.chats).toEqual([
      expect.objectContaining({ chatKey: CONTACT, estado: "recuperado", motivo: "ventana_cubierta", paginas: 3, recibidos: 5, nuevos: 4, existentes: 0 }),
    ]);
  });

  it("(b) un chat sin ancla posterior al rango no pide nada a WhatsApp y se registra como sin_ancla", async () => {
    const h = makeHarness({ config: { blockSize: 2 } });
    h.store.ensureChat(CONTACT_SIN_ANCLA, "individual", null);
    h.core.windowAnchors.push(ancla(CONTACT, "POST-1", FIN + 7200));
    responderPaginas(h, [[]]);

    const informe = await h.service.recuperarVentana(parametros());

    expect(h.net.fetchOlder).toHaveBeenCalledTimes(1);
    expect(h.net.fetchOlder.mock.calls[0]?.[0]).toMatchObject({ remoteJid: CONTACT });
    expect(informe.chats.find((c) => c.chatKey === CONTACT_SIN_ANCLA)).toMatchObject({ estado: "sin_ancla", motivo: "sin_ancla", paginas: 0 });
  });

  it("(c) repetir la recuperación no inserta nada nuevo: los mensajes ya están en el gateway", async () => {
    const h = makeHarness({ config: { blockSize: 2 } });
    h.core.windowAnchors.push(ancla(CONTACT, "POST-1", FIN + 7200));
    const paginas = [
      [mensaje("V-3", FIN - 3600), mensaje("V-2", FIN - 7200)],
      [mensaje("V-1", DESDE + 7200), mensaje("V-0", DESDE + 3600)],
      [mensaje("ANTES", DESDE - 3600)],
    ];
    responderPaginas(h, paginas);
    await h.service.recuperarVentana(parametros({ maxPorChat: 100 }));
    await h.service.drain();
    const tras1 = h.core.posted.length;

    responderPaginas(h, paginas);
    const segunda = await h.service.recuperarVentana(parametros({ maxPorChat: 100 }));
    await h.service.drain();

    expect(segunda.chats[0]).toMatchObject({ nuevos: 0, existentes: 4 });
    expect(h.core.posted.length).toBe(tras1);
  });

  it("(d) una respuesta vacía significa que WhatsApp no tiene más historial: recuperado sin_mas_historial", async () => {
    const h = makeHarness({ config: { blockSize: 2 } });
    h.core.windowAnchors.push(ancla(CONTACT, "POST-1", FIN + 7200));
    responderPaginas(h, [[]]);

    const informe = await h.service.recuperarVentana(parametros());

    expect(informe.chats[0]).toMatchObject({ estado: "recuperado", motivo: "sin_mas_historial", nuevos: 0 });
  });

  it("(e) sin respuesta a tiempo la página se registra como sin_respuesta y no se reintenta", async () => {
    const h = makeHarness({ config: { blockSize: 2, responseTimeoutMs: 40 } });
    h.core.windowAnchors.push(ancla(CONTACT, "POST-1", FIN + 7200));
    h.net.fetchOlder.mockImplementation(async () => "sid-sin-respuesta");

    const informe = await h.service.recuperarVentana(parametros());

    expect(h.net.fetchOlder).toHaveBeenCalledTimes(1);
    expect(informe.chats[0]).toMatchObject({ estado: "sin_respuesta", motivo: "sin_bloque_on_demand", paginas: 1 });
  });

  it("(f) tope de mensajes por chat: pide solo lo que falta y para en el tope como parcial", async () => {
    const h = makeHarness({ config: { blockSize: 2 } });
    h.core.windowAnchors.push(ancla(CONTACT, "POST-1", FIN + 7200));
    responderPaginas(h, [
      [mensaje("V-3", FIN - 3600), mensaje("V-2", FIN - 7200)],
      [mensaje("V-1", DESDE + 7200)],
    ]);

    const informe = await h.service.recuperarVentana(parametros({ maxPorChat: 3 }));
    await h.service.drain();

    expect(h.net.fetchOlder).toHaveBeenCalledTimes(2);
    expect(h.net.fetchOlder.mock.calls[1]?.[2]).toBe(1);
    expect(informe.chats[0]).toMatchObject({ estado: "parcial", motivo: "tope_mensajes", paginas: 2, recibidos: 3, nuevos: 3 });
  });

  it("(g) tope de intentos por chat: al agotar las páginas permitidas queda parcial con tope_intentos", async () => {
    const h = makeHarness({ config: { blockSize: 2 } });
    h.core.windowAnchors.push(ancla(CONTACT, "POST-1", FIN + 7200));
    responderPaginas(h, [[mensaje("V-3", FIN - 3600), mensaje("V-2", FIN - 7200)]]);

    const informe = await h.service.recuperarVentana(parametros({ maxIntentosPorChat: 1 }));

    expect(h.net.fetchOlder).toHaveBeenCalledTimes(1);
    expect(informe.chats[0]).toMatchObject({ estado: "parcial", motivo: "tope_intentos", paginas: 1 });
  });

  it("(h) dryRun devuelve el plan sin llamadas al socket ni a WhatsApp, aunque el socket esté cerrado", async () => {
    const h = makeHarness();
    h.store.ensureChat(CONTACT_SIN_ANCLA, "individual", null);
    h.core.windowAnchors.push(ancla(CONTACT, "POST-1", FIN + 7200));
    h.net.isConnected = false;

    const informe = await h.service.recuperarVentana(parametros({ dryRun: true }));

    expect(informe.dryRun).toBe(true);
    expect(informe.chats.find((c) => c.chatKey === CONTACT)).toMatchObject({ estado: "planificado", anclaAt: new Date((FIN + 7200) * 1000).toISOString() });
    expect(informe.chats.find((c) => c.chatKey === CONTACT_SIN_ANCLA)).toMatchObject({ estado: "sin_ancla" });
    expect(h.net.fetchOlder).not.toHaveBeenCalled();
    expect(h.net.resolvePn).not.toHaveBeenCalled();
    expect(h.core.posted).toHaveLength(0);
  });

  it("(i) chatIds limita el recorrido a esos chats", async () => {
    const h = makeHarness({ config: { blockSize: 2 } });
    h.store.ensureChat(CONTACT_TERCERO, "individual", null);
    h.core.windowAnchors.push(ancla(CONTACT, "POST-1", FIN + 7200), ancla(CONTACT_TERCERO, "POST-2", FIN + 7200));
    responderPaginas(h, [[]]);

    const informe = await h.service.recuperarVentana(parametros({ chatIds: [CONTACT] }));

    expect(informe.chats.map((c) => c.chatKey)).toEqual([CONTACT]);
    expect(h.net.fetchOlder).toHaveBeenCalledTimes(1);
  });

  it("(j) una ancla de un mensaje saliente pide con fromMe; en un grupo, con el participante del mensaje", async () => {
    const h = makeHarness({ config: { blockSize: 2 } });
    h.core.windowAnchors.push(
      ancla(CONTACT, "POST-OUT", FIN + 7200, { fromMe: true, senderJid: null }),
      ancla(GROUP, "POST-GRP", FIN + 7200, { fromMe: false, senderJid: CONTACT_TERCERO }),
    );
    responderPaginas(h, [[], []]);

    await h.service.recuperarVentana(parametros());

    const claves = h.net.fetchOlder.mock.calls.map((c) => c[0] as Record<string, unknown>);
    expect(claves.find((k) => k.id === "POST-OUT")).toMatchObject({ remoteJid: CONTACT, fromMe: true });
    expect(claves.find((k) => k.id === "POST-GRP")).toMatchObject({ remoteJid: GROUP, fromMe: false, participant: CONTACT_TERCERO });
  });

  it("(k) la conexión cae a mitad: el chat queda en error con socket_no_conectado y los restantes no se intentan", async () => {
    const h = makeHarness({ config: { blockSize: 2 } });
    h.core.windowAnchors.push(ancla(CONTACT, "POST-1", FIN + 7200), ancla(CONTACT_TERCERO, "POST-2", FIN + 7200));
    // La primera página llega, y la conexión cae justo después: la siguiente página no se pide.
    h.net.fetchOlder.mockImplementation(async () => {
      const sid = "sid-caida";
      setImmediate(() => {
        h.net.isConnected = false;
        h.service.captureSync(syncBatch({ messages: [mensaje("V-1", FIN - 3600), mensaje("V-0", FIN - 7200)], onDemandSessionId: sid }));
      });
      return sid;
    });

    const informe = await h.service.recuperarVentana(parametros());

    expect(h.net.fetchOlder).toHaveBeenCalledTimes(1);
    expect(informe.chats.find((c) => c.chatKey === CONTACT)).toMatchObject({ estado: "error", motivo: "socket_no_conectado" });
    expect(informe.chats.find((c) => c.chatKey === CONTACT_TERCERO)).toMatchObject({ estado: "error", motivo: "no_intentado" });
  });

  it("(l) con el socket cerrado y sin dryRun no empieza: VentanaError socket_no_conectado", async () => {
    const h = makeHarness();
    h.core.windowAnchors.push(ancla(CONTACT, "POST-1", FIN + 7200));
    h.net.isConnected = false;

    await expect(h.service.recuperarVentana(parametros())).rejects.toMatchObject({ code: "socket_no_conectado" });
    expect(h.net.fetchOlder).not.toHaveBeenCalled();
  });

  it("(m) si la base no responde: VentanaError base_no_disponible, sin tocar WhatsApp", async () => {
    const h = makeHarness();
    h.core.listWindowAnchors.mockRejectedValue(new Error("base caída"));

    await expect(h.service.recuperarVentana(parametros())).rejects.toBeInstanceOf(VentanaError);
    await expect(h.service.recuperarVentana(parametros())).rejects.toMatchObject({ code: "base_no_disponible" });
    expect(h.net.fetchOlder).not.toHaveBeenCalled();
  });

  it("(n) una segunda petición mientras corre la primera se rechaza con en_curso", async () => {
    const h = makeHarness({ config: { blockSize: 2 } });
    h.core.windowAnchors.push(ancla(CONTACT, "POST-1", FIN + 7200));
    responderPaginas(h, [[]]);

    const primera = h.service.recuperarVentana(parametros());
    await expect(h.service.recuperarVentana(parametros())).rejects.toMatchObject({ code: "en_curso" });
    await primera;
  });

  it("(p) no cambia el estado del chat ni encola un backfill: solo añade los mensajes de la ventana", async () => {
    const h = makeHarness({ config: { blockSize: 2 } });
    h.store.ensureChat(CONTACT, "individual", null);
    h.store.setChatState(CONTACT, "partial", "tope_profundidad");
    h.core.windowAnchors.push(ancla(CONTACT, "POST-1", FIN + 7200));
    responderPaginas(h, [
      [mensaje("V-3", FIN - 3600), mensaje("V-2", FIN - 7200)],
      [mensaje("ANTES", DESDE - 3600)],
    ]);

    await h.service.recuperarVentana(parametros({ maxPorChat: 100 }));
    await h.service.drain();

    // Dos páginas: ningún backfill del chat pidió más historial (su cursor no se movió).
    expect(h.net.fetchOlder).toHaveBeenCalledTimes(2);
    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "partial", motivo: "tope_profundidad" });
  });

  it("(o) con el historial desactivado no arranca: VentanaError desactivado", async () => {
    const h = makeHarness({ config: { enabled: false } });
    await expect(h.service.recuperarVentana(parametros())).rejects.toMatchObject({ code: "desactivado" });
  });
});

const LID_CONTACT = "100000000000001@lid";
const LID_TERCERO = "100000000000002@lid";

/** Almacén de mapeos de Baileys de la prueba: pares número <-> @lid conocidos. Solo lectura local (sin red). */
function almacenLid(h: ReturnType<typeof makeHarness>, pares: Array<[pn: string, lid: string]>, opciones: { sentidoLid?: boolean } = {}) {
  if (opciones.sentidoLid !== false) h.net.resolveLid.mockImplementation(async (pn: string) => pares.find(([p]) => p === pn)?.[1] ?? null);
  h.net.resolvePn.mockImplementation(async (lid: string) => pares.find(([, l]) => l === lid)?.[0] ?? null);
}

/** Responde cada petición con las páginas del chat que la pide (remoteJid de la clave), en orden. */
function responderPorChat(h: ReturnType<typeof makeHarness>, porChat: Record<string, Array<ReturnType<typeof mensaje>[]>>) {
  const indice = new Map<string, number>();
  h.net.fetchOlder.mockImplementation(async (key: { remoteJid?: string | null }) => {
    const chat = key.remoteJid ?? "";
    const n = indice.get(chat) ?? 0;
    indice.set(chat, n + 1);
    const sid = `sid-${chat}-${n + 1}`;
    const messages = porChat[chat]?.[n] ?? [];
    setImmediate(() => h.service.captureSync(syncBatch({ messages, onDemandSessionId: sid })));
    return sid;
  });
}

describe("recuperación de una ventana con chats cuyo alias es un @lid (emparejamiento D38, regla 1)", () => {
  it("(i) un bloque @lid de un chat con ancla @s.whatsapp.net y alias conocido se empareja y se inserta", async () => {
    const h = makeHarness({ config: { blockSize: 2 } });
    almacenLid(h, [[CONTACT, LID_CONTACT]]);
    h.core.windowAnchors.push(ancla(CONTACT, "POST-1", FIN + 7200));
    responderPaginas(h, [
      [mensaje("V-3", FIN - 3600, LID_CONTACT), mensaje("V-2", FIN - 7200, LID_CONTACT)],
      [mensaje("V-1", DESDE + 7200, LID_CONTACT), mensaje("V-0", DESDE + 3600, LID_CONTACT)],
      [mensaje("ANTES", DESDE - 3600, LID_CONTACT)],
    ]);

    const informe = await h.service.recuperarVentana(parametros({ maxPorChat: 100 }));
    await h.service.drain();

    expect(informe.chats).toEqual([
      expect.objectContaining({ chatKey: CONTACT, estado: "recuperado", motivo: "ventana_cubierta", paginas: 3, recibidos: 5, nuevos: 4, existentes: 0 }),
    ]);
    expect(h.core.posted.map((e) => e.providerMessageId).sort()).toEqual(["V-0", "V-1", "V-2", "V-3"]);
    // El núcleo recibe el @lid con el número como alias: la identidad canónica la decide él (postHistoryAlCore).
    expect(h.core.posted.every((e) => e.chatAlternateJid === CONTACT)).toBe(true);
  });

  it("(ii) sin alias conocido, el bloque @lid se descarta y el chat queda con motivo sin_alias_lid", async () => {
    const h = makeHarness({ config: { blockSize: 2 } });
    almacenLid(h, []);
    h.core.windowAnchors.push(ancla(CONTACT, "POST-1", FIN + 7200));
    responderPaginas(h, [[mensaje("V-3", FIN - 3600, LID_CONTACT), mensaje("V-2", FIN - 7200, LID_CONTACT)]]);

    const informe = await h.service.recuperarVentana(parametros());
    await h.service.drain();

    expect(informe.chats[0]).toMatchObject({ estado: "sin_respuesta", motivo: "sin_alias_lid", paginas: 1, nuevos: 0 });
    expect(h.core.posted).toHaveLength(0);
  });

  it("(iii) repetir la recuperación con alias conocido no inserta nada nuevo", async () => {
    const h = makeHarness({ config: { blockSize: 2 } });
    almacenLid(h, [[CONTACT, LID_CONTACT]]);
    h.core.windowAnchors.push(ancla(CONTACT, "POST-1", FIN + 7200));
    const paginas = [
      [mensaje("V-3", FIN - 3600, LID_CONTACT), mensaje("V-2", FIN - 7200, LID_CONTACT)],
      [mensaje("V-1", DESDE + 7200, LID_CONTACT), mensaje("V-0", DESDE + 3600, LID_CONTACT)],
      [mensaje("ANTES", DESDE - 3600, LID_CONTACT)],
    ];
    responderPaginas(h, paginas);
    await h.service.recuperarVentana(parametros({ maxPorChat: 100 }));
    await h.service.drain();
    const tras1 = h.core.posted.length;

    responderPaginas(h, paginas);
    const segunda = await h.service.recuperarVentana(parametros({ maxPorChat: 100 }));
    await h.service.drain();

    expect(tras1).toBe(4);
    expect(segunda.chats[0]).toMatchObject({ estado: "recuperado", nuevos: 0, existentes: 4 });
    expect(h.core.posted.length).toBe(tras1);
  });

  it("(iv) el bloque de otro chat no se mezcla: el alias @lid de otro contacto no empareja este chat", async () => {
    const h = makeHarness({ config: { blockSize: 2 } });
    almacenLid(h, [
      [CONTACT, LID_CONTACT],
      [CONTACT_TERCERO, LID_TERCERO],
    ]);
    h.core.windowAnchors.push(ancla(CONTACT, "POST-1", FIN + 7200), ancla(CONTACT_TERCERO, "POST-2", FIN + 7200));
    responderPorChat(h, {
      // Lo que WhatsApp devuelve para CONTACT son mensajes de CONTACT_TERCERO: no es su bloque.
      [CONTACT]: [[mensaje("Y-1", FIN - 3600, LID_TERCERO), mensaje("Y-0", FIN - 7200, LID_TERCERO)]],
      [CONTACT_TERCERO]: [[mensaje("X-1", FIN - 3600, LID_TERCERO), mensaje("X-0", DESDE - 3600, LID_TERCERO)]],
    });

    const informe = await h.service.recuperarVentana(parametros({ maxPorChat: 100 }));
    await h.service.drain();

    expect(informe.chats.find((c) => c.chatKey === CONTACT)).toMatchObject({ estado: "sin_respuesta", motivo: "sin_bloque_on_demand", nuevos: 0 });
    expect(informe.chats.find((c) => c.chatKey === CONTACT_TERCERO)).toMatchObject({ estado: "recuperado", nuevos: 1 });
    expect(h.core.posted.map((e) => e.providerMessageId)).toEqual(["X-1"]);
    expect(h.core.posted[0]?.chatAlternateJid).toBe(CONTACT_TERCERO);
  });

  it("(v) el alias se conoce solo en sentido @lid -> número: el bloque se empareja igualmente", async () => {
    const h = makeHarness({ config: { blockSize: 2 } });
    almacenLid(h, [[CONTACT, LID_CONTACT]], { sentidoLid: false });
    h.core.windowAnchors.push(ancla(CONTACT, "POST-1", FIN + 7200));
    responderPaginas(h, [[mensaje("V-1", FIN - 3600, LID_CONTACT), mensaje("V-0", DESDE - 3600, LID_CONTACT)]]);

    const informe = await h.service.recuperarVentana(parametros({ maxPorChat: 100 }));
    await h.service.drain();

    expect(informe.chats[0]).toMatchObject({ estado: "recuperado", motivo: "ventana_cubierta", nuevos: 1 });
    expect(h.core.posted.map((e) => e.providerMessageId)).toEqual(["V-1"]);
  });
});
