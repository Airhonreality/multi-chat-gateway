import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, expect, vi, afterEach } from "vitest";
import { CoreClient, InfraError } from "../src/protocol";

afterEach(() => vi.unstubAllGlobals());

/** Núcleo local que no responde (`sin-respuesta`) o que envía cabeceras y nunca el cuerpo (`cuerpo-colgado`). */
async function nucleoColgado(modo: "sin-respuesta" | "cuerpo-colgado") {
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    req.resume();
    if (modo === "cuerpo-colgado") res.writeHead(200, { "content-type": "application/json" });
  };
  const server: Server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

describe("CoreClient tiempo límite", () => {
  it("una petición al núcleo que no responde se corta y queda como InfraError (se reintenta sin gastar intento)", async () => {
    const servidor = await nucleoColgado("sin-respuesta");
    const core = new CoreClient(servidor.url, "gw", "secret", 50);
    const started = Date.now();
    try {
      const error = await core.postChatStates([{ chatJid: "5215512345678@s.whatsapp.net", state: "complete" }]).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(InfraError);
      expect((error as Error).message).toContain("tras 50 ms");
      expect(Date.now() - started).toBeLessThan(3_000);
    } finally {
      await servidor.close();
    }
  });

  it("una respuesta cuyo cuerpo no llega también se corta como InfraError", async () => {
    const servidor = await nucleoColgado("cuerpo-colgado");
    const core = new CoreClient(servidor.url, "gw", "secret", 50);
    try {
      const error = await core.postChatStates([{ chatJid: "5215512345678@s.whatsapp.net", state: "complete" }]).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(InfraError);
      expect((error as Error).message).toContain("tras 50 ms");
    } finally {
      await servidor.close();
    }
  });
});

describe("CoreClient GET sin cuerpo", () => {
  it("claimCommands hace GET sin body (fetch no admite body en GET)", async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      // Reproduce el comportamiento real de fetch: GET con body (aunque sea "") lanza.
      if ((init.method === "GET" || init.method === "HEAD") && init.body !== undefined) {
        throw new TypeError("Request with GET/HEAD method cannot have body.");
      }
      return new Response(JSON.stringify({ commands: [{ id: "c1" }] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const core = new CoreClient("http://localhost:50298", "gw", "secret");
    const commands = await core.claimCommands(10);
    expect(commands).toEqual([{ id: "c1" }]);
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBeUndefined();
  });
});

describe("CoreClient firma sin query string", () => {
  it("la firma usa la ruta sin ?limit y la URL sí conserva el parámetro", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify({ commands: [] }), { status: 200 });
    }));
    const core = new CoreClient("http://localhost:50298", "gw", "secret");
    await core.claimCommands(10);
    expect(urls[0]).toBe("http://localhost:50298/api/gateway/commands?limit=10");
  });
});
