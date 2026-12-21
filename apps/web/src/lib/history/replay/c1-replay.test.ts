import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createLiveContainer, openDatabase } from "@agency/db";
import { aplicarApagon, replayLineas } from "./c1-replay";
import { esColumnaDeSistema, tablasQueDifieren } from "./clave-natural";

const CHAT_A = "573000000000@s.whatsapp.net";
const CHAT_B = "573111111111@s.whatsapp.net";
const LID_A = "123456789012345@lid";
/** Hora de los mensajes sintéticos: 2026-12-18T09:00:00Z en segundos. */
const HORA_09 = 1_797_584_400;

function mensaje(jid: string, id: string, segundos: number, texto: string) {
  return {
    key: { remoteJid: jid, fromMe: false, id },
    message: { conversation: texto },
    messageTimestamp: segundos,
    pushName: "Contacto",
  };
}

/** Registro de captura con la forma de la captura cruda (seq, ts, event, payload). */
function registro(seq: number, ts: string, event: string, payload: unknown): string {
  return JSON.stringify({ seq, ts, event, payload });
}

/** Ventana de apagón sintética: [10:01, 10:03) del 18 de diciembre. */
const VENTANA = { desde: "2026-12-18T10:01:00.000Z", hasta: "2026-12-18T10:03:00.000Z" };

/**
 * Captura para el apagón: un lote previo al apagón, un mensaje en vivo dentro de la ventana (A-10 y A-11), y un bloque
 * ON_DEMAND grabado después de la ventana. `bloqueDeLaVentana` decide si el bloque repite los mensajes de la ventana.
 */
function capturaApagon(bloqueDeLaVentana: boolean): string[] {
  const enVentana = [mensaje(CHAT_A, "A-11", HORA_09 + 7200, "once"), mensaje(CHAT_A, "A-10", HORA_09 + 3600, "diez")];
  return [
    registro(1, "2026-12-18T10:00:00.000Z", "messaging-history.set", {
      syncType: 0,
      isLatest: false,
      chats: [],
      contacts: [],
      messages: [mensaje(CHAT_A, "A-09", HORA_09, "nueve")],
    }),
    registro(2, "2026-12-18T10:01:30.000Z", "messages.upsert", { type: "notify", messages: enVentana }),
    registro(3, "2026-12-18T10:04:00.000Z", "messaging-history.set", {
      syncType: 6,
      isLatest: false,
      chats: [],
      contacts: [],
      messages: bloqueDeLaVentana ? enVentana : [mensaje(CHAT_B, "B-1", HORA_09 - 3600, "uno")],
    }),
    registro(4, "2026-12-18T10:05:00.000Z", "messages.upsert", {
      type: "notify",
      messages: [mensaje(CHAT_A, "A-12", HORA_09 + 10800, "doce")],
    }),
  ];
}

/** Captura sintética con la forma de la captura cruda: un lote de historial, un evento en vivo y uno que no interesa. */
function capturaSintetica(): string[] {
  const registros = [
    {
      seq: 1,
      ts: "2026-12-18T10:00:00.000Z",
      event: "messaging-history.set",
      payload: {
        syncType: 0,
        isLatest: false,
        chats: [],
        contacts: [],
        messages: [
          mensaje(CHAT_A, "A-10", HORA_09 + 3600, "diez"),
          mensaje(CHAT_A, "A-09", HORA_09, "nueve"),
          mensaje(CHAT_B, "B-1", HORA_09 - 3600, "uno"),
          mensaje("status@broadcast", "S-1", HORA_09, "estado"),
        ],
      },
    },
    {
      seq: 2,
      ts: "2026-12-18T10:01:00.000Z",
      event: "messages.upsert",
      payload: {
        type: "notify",
        messages: [
          mensaje(CHAT_A, "A-11", HORA_09 + 7200, "once"),
          mensaje(CHAT_A, "A-10", HORA_09 + 3600, "diez"),
          { key: { remoteJid: CHAT_B, fromMe: false, id: "R-1" }, message: { reactionMessage: { text: "ok" } }, messageTimestamp: HORA_09 },
          // Chat @lid con su número como alias: ejercita contact_identities (identidad alternativa del contacto).
          {
            key: { remoteJid: LID_A, remoteJidAlt: CHAT_A, fromMe: false, id: "L-1" },
            message: { conversation: "por lid" },
            messageTimestamp: HORA_09 + 9000,
            pushName: "Contacto",
          },
        ],
      },
    },
    { seq: 3, ts: "2026-12-18T10:02:00.000Z", event: "creds.update", payload: { noInteresa: true } },
  ];
  return registros.map((r) => JSON.stringify(r));
}

describe("replay C1: determinismo con ids y reloj inyectados", () => {
  it("dos ejecuciones sobre la misma captura dan el mismo hash en cada tabla", async () => {
    const lineas = capturaSintetica();

    const pasada1 = await replayLineas(lineas);
    const pasada2 = await replayLineas(lineas);

    // Que la ingesta haya ocurrido: sin esto, dos pasadas vacías darían igual.
    expect(pasada1.ingeridos).toBe(5);
    expect(pasada1.duplicados).toBe(1);
    expect(pasada1.omitidos).toEqual({ estado: 1, reaccion: 1 });
    expect(pasada1.fallos).toEqual({});
    expect(pasada1.tablas.find((t) => t.tabla === "messages")?.filas).toBe(5);
    expect(pasada1.tablas.find((t) => t.tabla === "contact_identities")?.filas).toBeGreaterThan(0);

    expect(tablasQueDifieren(pasada1.tablas, pasada2.tablas)).toEqual([]);
    expect(pasada2.sha256).toBe(pasada1.sha256);
  }, 120_000);

  it("el hash cambia si cambia el contenido de la captura", async () => {
    const base = capturaSintetica();
    const cambiada = base.map((linea) => linea.replace(/"diez"/g, '"diez cambiado"'));

    const original = await replayLineas(base);
    const modificada = await replayLineas(cambiada);

    expect(modificada.sha256).not.toBe(original.sha256);
    expect(tablasQueDifieren(original.tablas, modificada.tablas)).toContain("messages");
  }, 120_000);

  it("el hash por clave natural no cambia con el orden de generación de los ids (D118)", async () => {
    const lineas = capturaSintetica();

    // Con otro contador los uuid generados cambian (uuidDe(100) frente a uuidDe(5001)); el hash no debe cambiar.
    const base = await replayLineas(lineas);
    const otrosIds = await replayLineas(lineas, { primerIdGenerado: 5_000 });

    expect(otrosIds.ingeridos).toBe(base.ingeridos);
    expect(tablasQueDifieren(base.tablas, otrosIds.tablas)).toEqual([]);
    expect(otrosIds.sha256).toBe(base.sha256);
  }, 120_000);

  it("el comparador por clave natural detecta un cambio en la clave de un mensaje y en el chat (D118)", async () => {
    const base = capturaSintetica();
    const otroId = base.map((linea) => linea.replace(/"B-1"/g, '"B-9"'));
    const otroChat = base.map((linea) => linea.replace(/573111111111@s\.whatsapp\.net/g, "573222222222@s.whatsapp.net"));

    const original = await replayLineas(base);
    const conOtroId = await replayLineas(otroId);
    const conOtroChat = await replayLineas(otroChat);

    // La clave natural del mensaje es (canal, providerMessageId): cambiarla debe aparecer en messages.
    expect(tablasQueDifieren(original.tablas, conOtroId.tablas)).toContain("messages");
    // El chat es la clave de la conversación y del contacto: cambiarlo debe aparecer en conversations y contacts.
    const difierenChat = tablasQueDifieren(original.tablas, conOtroChat.tablas);
    expect(difierenChat).toContain("conversations");
    expect(difierenChat).toContain("messages");
    expect(conOtroChat.sha256).not.toBe(original.sha256);
  }, 120_000);
});

describe("replay C1: apagón simulado con reinyección ON_DEMAND (U4, D115)", () => {
  it("un bloque ON_DEMAND que cubre la ventana da la misma base que la pasada completa, con R1 y R2 a 0", async () => {
    const lineas = capturaApagon(true);

    const completa = await replayLineas(lineas, { medirInvariantes: true });
    const apagon = await replayLineas(lineas, { apagon: VENTANA, medirInvariantes: true });

    // Cobertura: los dos mensajes de la ventana vuelven con el bloque ON_DEMAND reinyectado en T2.
    expect(apagon.apagon).toEqual({
      ventana: VENTANA,
      registrosRecortados: 1,
      mensajesVentana: 2,
      mensajesCubiertos: 2,
      bloquesReinyectados: 1,
    });
    expect(completa.ingeridos).toBe(4);
    expect(apagon.ingeridos).toBe(4);

    expect(tablasQueDifieren(completa.tablas, apagon.tablas)).toEqual([]);
    expect(apagon.sha256).toBe(completa.sha256);

    expect(apagon.invariantes).toEqual({
      chats: 1,
      chatsConMensajes: 1,
      mensajes: 4,
      duplicadosProviderMessageId: 0,
      chatsSinUltimoMensajeNulo: 0,
      chatsUltimoMensajeDistinto: 0,
      inversiones: 0,
      mensajesFueraDePosicion: 0,
      chatsSecuenciaRota: 0,
    });
  }, 120_000);

  it("una ventana sin bloque que la cubra informa cobertura incompleta y da una base distinta", async () => {
    const lineas = capturaApagon(false);

    const completa = await replayLineas(lineas);
    const apagon = await replayLineas(lineas, { apagon: VENTANA });

    expect(apagon.apagon).toEqual({
      ventana: VENTANA,
      registrosRecortados: 1,
      mensajesVentana: 2,
      mensajesCubiertos: 0,
      bloquesReinyectados: 0,
    });
    // Los dos mensajes de la ventana se han perdido: la base de la pasada con apagón tiene dos mensajes menos.
    expect(apagon.mensajesMapeados).toBe(completa.mensajesMapeados - 2);
    expect(apagon.sha256).not.toBe(completa.sha256);
    expect(tablasQueDifieren(completa.tablas, apagon.tablas)).toContain("messages");
  }, 120_000);

  it("aplicarApagon no ingiere: solo quita la ventana y reinyecta el bloque en T2, en su orden", () => {
    const lineas = capturaApagon(true);
    const { lineas: salida, cobertura } = aplicarApagon(lineas, VENTANA);
    const eventos = salida.map((linea) => JSON.parse(linea) as { seq: number; event: string });

    // Sin el upsert de la ventana (seq 2); el bloque ON_DEMAND (seq 3) entra antes del primer registro con ts >= T2.
    expect(eventos.map((e) => e.seq)).toEqual([1, 3, 3, 4]);
    expect(cobertura.registrosRecortados).toBe(1);
    expect(cobertura.bloquesReinyectados).toBe(1);
  });

  it("rechaza una ventana vacía o invertida", () => {
    expect(() => aplicarApagon(capturaApagon(true), { desde: VENTANA.hasta, hasta: VENTANA.desde })).toThrow(/ventana/);
  });
});

describe("comportamiento por defecto sin inyección", () => {
  it("sin ids ni reloj, el contenedor genera UUID aleatorios y usa el reloj del sistema", async () => {
    const container = await createLiveContainer({
      pglite: await openDatabase(),
      masterKey: randomBytes(32),
      realMode: true,
    });
    try {
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const a = container.ids.next();
      const b = container.ids.next();
      expect(a).toMatch(uuid);
      expect(b).toMatch(uuid);
      expect(a).not.toBe(b);
      expect(Math.abs(container.clock.now().getTime() - Date.now())).toBeLessThan(5_000);
    } finally {
      await container.close();
    }
  });

  it("solo created_at y updated_at quedan fuera del hash: el resto de columnas de datos se comparan", () => {
    expect(esColumnaDeSistema("created_at")).toBe(true);
    expect(esColumnaDeSistema("updated_at")).toBe(true);
    expect(esColumnaDeSistema("occurred_at")).toBe(false);
    expect(esColumnaDeSistema("last_message_at")).toBe(false);
    expect(esColumnaDeSistema("first_seen_at")).toBe(false);
    expect(esColumnaDeSistema("body")).toBe(false);
  });
});
