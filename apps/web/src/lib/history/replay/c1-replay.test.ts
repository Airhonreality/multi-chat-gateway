import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createLiveContainer, openDatabase } from "@agency/db";
import { esColumnaDeSistema, replayLineas, tablasQueDifieren } from "./c1-replay";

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

  it("la regla de columnas de sistema excluye *_at de sistema y conserva las horas del mensaje", () => {
    expect(esColumnaDeSistema("created_at")).toBe(true);
    expect(esColumnaDeSistema("updated_at")).toBe(true);
    expect(esColumnaDeSistema("occurred_at")).toBe(false);
    expect(esColumnaDeSistema("body")).toBe(false);
  });
});
