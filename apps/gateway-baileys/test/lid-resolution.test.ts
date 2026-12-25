import { describe, expect, it, vi } from "vitest";
import { telefonoDeLid } from "../src/lid-resolution";
import { toIncomingText } from "../src/socket";

/*
 * C5 (ronda de estabilidad): el alias que trae el propio mensaje gana al almacén de Baileys, y el almacén
 * solo se consulta cuando el mensaje no trae un alias válido.
 */

const LID = "123456789012345@lid";
const PN = "573126314409@s.whatsapp.net";

describe("telefonoDeLid: alias del mensaje antes que el almacén", () => {
  it("con alias @s.whatsapp.net en el mensaje, no consulta el almacén", async () => {
    const almacen = vi.fn(async () => "573000000000@s.whatsapp.net");
    expect(await telefonoDeLid(LID, PN, almacen)).toBe(PN);
    expect(almacen).not.toHaveBeenCalled();
  });

  it("sin alias, consulta el almacén de Baileys", async () => {
    const almacen = vi.fn(async () => PN);
    expect(await telefonoDeLid(LID, null, almacen)).toBe(PN);
    expect(almacen).toHaveBeenCalledWith(LID);
  });

  it("un alias que no es un número (p. ej. otro @lid) se ignora y se consulta el almacén", async () => {
    const almacen = vi.fn(async () => PN);
    expect(await telefonoDeLid(LID, "999@lid", almacen)).toBe(PN);
    expect(almacen).toHaveBeenCalledTimes(1);
  });

  it("si ni el mensaje ni el almacén lo conocen, devuelve null", async () => {
    expect(await telefonoDeLid(LID, undefined, async () => null)).toBeNull();
  });

  it("un jid que no es @lid no consulta nada y devuelve null", async () => {
    const almacen = vi.fn(async () => PN);
    expect(await telefonoDeLid(PN, PN, almacen)).toBeNull();
    expect(almacen).not.toHaveBeenCalled();
  });
});

describe("toIncomingText conserva los alias del mensaje", () => {
  it("copia remoteJidAlt y participantAlt de la clave", () => {
    const msg = {
      key: { remoteJid: LID, remoteJidAlt: PN, participant: "55500@lid", participantAlt: "573001112233@s.whatsapp.net", id: "M1", fromMe: false },
      message: { conversation: "hola" },
      messageTimestamp: 1_750_000_000,
    } as never;
    const incoming = toIncomingText(msg);
    expect(incoming).toMatchObject({ jid: LID, alternateJid: PN, participantAlternateJid: "573001112233@s.whatsapp.net" });
  });
});
