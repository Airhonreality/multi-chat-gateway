import { describe, expect, it } from "vitest";
import { esEstadoWhatsapp } from "./estados-whatsapp";

describe("esEstadoWhatsapp", () => {
  it("reconoce los estados de WhatsApp y no confunde chats", () => {
    expect(esEstadoWhatsapp("status@broadcast")).toBe(true);
    expect(esEstadoWhatsapp("34600111222@s.whatsapp.net")).toBe(false);
    expect(esEstadoWhatsapp("123-456@g.us")).toBe(false);
    expect(esEstadoWhatsapp(null)).toBe(false);
  });
});
