import { setImmediate } from "node:timers";
import { describe, expect, it } from "vitest";
import { CONTACT, makeHarness, syncBatch, waMessage, BASE_SEGUNDOS_PRUEBA } from "./helpers";

const AHORA_MS = 1_750_000_000_000;
const CLAVE_BACKFILL = `backfill|${CONTACT}`;
const CURSOR_PROPIO = JSON.stringify({ remoteJid: CONTACT, fromMe: true, id: "PROPIO-1000" });

describe("walk con cursor de mensaje propio (ancla fromMe)", () => {
  it("una respuesta solo de mensajes propios avanza el cursor y sigue, en vez de cerrar el chat", async () => {
    // blockSize 2: la página de dos mensajes propios no es menor que el bloque, así que el recorrido sigue (D3).
    const h = makeHarness({ config: { blockSize: 2 } });
    h.store.ensureChat(CONTACT, "individual", null);
    // Chat sin ancla entrante: su cursor es su mensaje propio más antiguo (sonda del grupo B).
    h.store.advanceCursor(CONTACT, CURSOR_PROPIO, BASE_SEGUNDOS_PRUEBA + 1000);
    h.store.setChatState(CONTACT, "pending");
    h.store.enqueue("backfill_chat", CLAVE_BACKFILL, { chatJid: CONTACT }, AHORA_MS);
    const paginas = [
      [
        waMessage({ id: "P900", fromMe: true, seconds: BASE_SEGUNDOS_PRUEBA + 900, message: { conversation: "uno" } }),
        waMessage({ id: "P800", fromMe: true, seconds: BASE_SEGUNDOS_PRUEBA + 800, message: { conversation: "dos" } }),
      ],
      [],
    ];
    const cursores: Array<{ id: string | undefined; ts: number }> = [];
    let pagina = 0;
    h.net.fetchOlder.mockImplementation(async (key: { id?: string }, ts: number) => {
      cursores.push({ id: key.id, ts });
      const sid = `sid-${pagina + 1}`;
      const messages = paginas[pagina] ?? [];
      pagina += 1;
      setImmediate(() => h.service.captureSync(syncBatch({ messages, onDemandSessionId: sid })));
      return sid;
    });

    await h.service.drain();

    // La página vacía cierra el recorrido, pero sin ancla recibida el cierre es partial y no complete (D50): un mensaje
    // propio no es ancla válida. Antes de la unidad 3a este caso terminaba complete.
    expect(cursores).toEqual([
      { id: "PROPIO-1000", ts: BASE_SEGUNDOS_PRUEBA + 1000 },
      { id: "P800", ts: BASE_SEGUNDOS_PRUEBA + 800 },
    ]);
    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "partial", motivo: "sin_ancla_valida" });
  });
});
