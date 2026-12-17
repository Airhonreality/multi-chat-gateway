import type { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

/* Ruta de tokens de realtime en modo sse: no debe devolver un token fijo. Se simulan la sesión y el
   contenedor; no se abre ninguna base ni servicio externo. */

const requireSession = vi.fn();
vi.mock("@/lib/auth/guard", () => ({ requireSession: (...args: unknown[]) => requireSession(...args) }));
vi.mock("@/lib/runtime", () => ({ getRuntime: vi.fn(async () => ({ container: {} })) }));

const { GET, POST } = await import("./route");

function request(method: "GET" | "POST"): NextRequest {
  return new Request("http://localhost/api/realtime/token", { method }) as unknown as NextRequest;
}

const SESSION_OK = {
  ok: true,
  session: { organizationId: "11111111-1111-4111-8111-111111111111" },
};

describe("/api/realtime/token en modo sse", () => {
  let previousMode: string | undefined;

  beforeEach(() => {
    previousMode = process.env.REALTIME_MODE;
    delete process.env.REALTIME_MODE;
    requireSession.mockReset();
  });

  afterEach(() => {
    if (previousMode === undefined) delete process.env.REALTIME_MODE;
    else process.env.REALTIME_MODE = previousMode;
  });

  it("POST con sesión: 404 explícito, sin token ni canal falso", async () => {
    requireSession.mockResolvedValue(SESSION_OK);

    const res = await POST(request("POST"));
    const body = (await res.json()) as Record<string, unknown>;

    expect(res.status).toBe(404);
    expect(body).toEqual({ error: { code: "NOT_FOUND", message: "No encontrado" } });
    expect(JSON.stringify(body)).not.toContain("mock-realtime-token");
    expect(body).not.toHaveProperty("token");
    expect(body).not.toHaveProperty("channel");
  });

  it("POST sin sesión: 401 de la guardia, antes de cualquier respuesta de token", async () => {
    requireSession.mockResolvedValue({
      ok: false,
      response: NextResponse.json({ error: { code: "UNAUTHENTICATED" } }, { status: 401 }),
    });

    const res = await POST(request("POST"));

    expect(res.status).toBe(401);
  });

  it("GET responde 404 igual que POST", async () => {
    const res = await GET(request("GET"));

    expect(res.status).toBe(404);
    expect(requireSession).not.toHaveBeenCalled();
  });
});
