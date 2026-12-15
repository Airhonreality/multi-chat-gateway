import { describe, it, expect, vi, afterEach } from "vitest";
import { CoreClient } from "../src/protocol";

afterEach(() => vi.unstubAllGlobals());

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
