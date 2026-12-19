import { describe, expect, it } from "vitest";
import { POST } from "./route";

describe("POST /api/local/enviar", () => {
  it("responde 403 sin tocar el runtime cuando la petición no es local", async () => {
    const request = new Request("http://192.168.1.20:50298/api/local/enviar", {
      method: "POST",
      headers: { "content-type": "application/json", host: "192.168.1.20:50298" },
      body: JSON.stringify({ jid: "34600000000@s.whatsapp.net", text: "hola" }),
    });
    const response = await POST(request as never);
    expect(response.status).toBe(403);
    expect((await response.json()).error.code).toBe("FORBIDDEN");
  });
});
