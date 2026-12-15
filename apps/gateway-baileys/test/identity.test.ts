import { describe, expect, it, vi } from "vitest";
import { maskJid, maskUser, resolveRequestJid, resolveSendJid } from "../src/history/identity";

const LID = "280293961420929@lid";
const PN = "573126314409@s.whatsapp.net";

describe("maskUser / maskJid", () => {
  it("enmascara el número nacional conservando 4 cifras al inicio y al final", () => {
    expect(maskUser("573126314409")).toBe("3126***4409");
    expect(maskJid(PN)).toBe("3126***4409@s.whatsapp.net");
  });

  it("quita el sufijo de dispositivo antes de enmascarar", () => {
    expect(maskJid("573126314409:12@s.whatsapp.net")).toBe("3126***4409@s.whatsapp.net");
  });

  it("no revela números demasiado cortos", () => {
    expect(maskUser("1234")).toBe("***");
    expect(maskJid("abc")).toBe("***");
  });
});

describe("resolveRequestJid", () => {
  it("pide por número cuando el @lid tiene mapeo conocido", async () => {
    const lookup = vi.fn(async () => PN);
    await expect(resolveRequestJid(LID, lookup)).resolves.toEqual({ requestJid: PN, pnJid: PN });
    expect(lookup).toHaveBeenCalledWith(LID);
  });

  it("mantiene el @lid cuando no hay mapeo", async () => {
    await expect(resolveRequestJid(LID, async () => null)).resolves.toEqual({ requestJid: LID, pnJid: null });
  });

  it("mantiene el @lid si el almacén de mapeos falla", async () => {
    const lookup = async () => {
      throw new Error("disco no disponible");
    };
    await expect(resolveRequestJid(LID, lookup)).resolves.toEqual({ requestJid: LID, pnJid: null });
  });

  it("no consulta ni cambia JIDs que no son @lid", async () => {
    const lookup = vi.fn(async () => PN);
    await expect(resolveRequestJid(PN, lookup)).resolves.toEqual({ requestJid: PN, pnJid: null });
    await expect(resolveRequestJid("12345-67890@g.us", lookup)).resolves.toEqual({ requestJid: "12345-67890@g.us", pnJid: null });
    expect(lookup).not.toHaveBeenCalled();
  });

  it("descarta una respuesta que no es un JID de número", async () => {
    await expect(resolveRequestJid(LID, async () => "280293961420929@lid")).resolves.toEqual({ requestJid: LID, pnJid: null });
  });
});

describe("resolveSendJid", () => {
  it("envía a un @lid con número conocido por su número", async () => {
    await expect(resolveSendJid(LID, async () => PN)).resolves.toBe(PN);
  });

  it("mantiene el @lid si no hay mapeo", async () => {
    await expect(resolveSendJid(LID, async () => null)).resolves.toBe(LID);
  });

  it("no consulta el mapeo para un número", async () => {
    const lookup = vi.fn(async () => LID);
    await expect(resolveSendJid(PN, lookup)).resolves.toBe(PN);
    expect(lookup).not.toHaveBeenCalled();
  });

  it("un número sin dominio se envía como número de WhatsApp", async () => {
    await expect(resolveSendJid("573126314409", async () => null)).resolves.toBe(PN);
  });
});
