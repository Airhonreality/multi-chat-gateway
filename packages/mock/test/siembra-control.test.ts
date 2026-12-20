import { describe, expect, it } from "vitest";
import { MockContainer } from "../src/container";
import { CONVERSATIONS } from "../src/fixtures";

/*
 * D99: la siembra de conversaciones reemplaza la fila entera, también sus campos de control. save() ya no los escribe
 * en filas existentes (D97), así que sin esta prueba una siembra sobre datos previos dejaría el estado, las no leídas,
 * el modo, la versión y el último seq de la fila anterior.
 */
describe("mock: la siembra reemplaza el control de una fila existente (D99)", () => {
  it("deja estado, no leídas, modo automático, versión y último seq del fixture", async () => {
    const container = new MockContainer();
    const base = CONVERSATIONS[0]!;
    await container.conversations.save({
      ...base,
      status: "closed",
      unreadCount: 3,
      automode: "HUMAN",
      version: 9,
      lastSeq: 40,
    });

    await container.seedConversations([
      { ...base, status: "open", unreadCount: 0, automode: "AI_ON", version: 2, lastSeq: 7 },
    ]);

    expect(await container.conversations.findById(base.id, base.organizationId)).toMatchObject({
      status: "open",
      unreadCount: 0,
      automode: "AI_ON",
      version: 2,
      lastSeq: 7,
    });
  });
});
