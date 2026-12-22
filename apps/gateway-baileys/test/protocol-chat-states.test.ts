import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreClient, InfraError } from "../src/protocol";

/* Lote de estados de chat (H5): cada resultado se empareja con su chat por posición. */

afterEach(() => {
  vi.unstubAllGlobals();
});

const lote = [
  { chatJid: "5215511110001@s.whatsapp.net", state: "complete", motivo: "completo_segun_whatsapp" },
  { chatJid: "5215511110002@s.whatsapp.net", state: "partial", motivo: "limite_mensajes" },
] as const;

function respondiendoCon(results: Array<{ chatJid: string; updated: boolean }>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ results }), { status: 200 })),
  );
}

describe("CoreClient.postChatStates: correspondencia de resultados", () => {
  it("acepta un lote cuyos resultados vienen en el mismo orden que los chats", async () => {
    respondiendoCon([
      { chatJid: lote[0].chatJid, updated: true },
      { chatJid: lote[1].chatJid, updated: true },
    ]);
    const core = new CoreClient("http://localhost:50298", "gw", "secret");

    const resultados = await core.postChatStates([...lote]);

    expect(resultados.map((r) => r.chatJid)).toEqual([lote[0].chatJid, lote[1].chatJid]);
  });

  it("rechaza un lote cuyos resultados vienen en otro orden: el chat no se asocia a la respuesta de otro", async () => {
    respondiendoCon([
      { chatJid: lote[1].chatJid, updated: true },
      { chatJid: lote[0].chatJid, updated: true },
    ]);
    const core = new CoreClient("http://localhost:50298", "gw", "secret");

    await expect(core.postChatStates([...lote])).rejects.toBeInstanceOf(InfraError);
  });
});
