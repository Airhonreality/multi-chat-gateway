import { describe, expect, it, vi } from "vitest";
import { LID_IDENTIDADES_LOTE_MAX, enviarMapeosLid, recolectarMapeosLid } from "../src/lid-identidades";

/*
 * Recolector de identidades LID (sesión 3). Tras el resync del app state, el gateway lee su almacén de Baileys (sin red)
 * para cada chat con número y envía al núcleo los pares teléfono ↔ @lid. Sin par conocido no llama al servidor.
 */

const PN_A = "573126314409@s.whatsapp.net";
const LID_A = "280293961420929@lid";
const PN_B = "34600000002@s.whatsapp.net";
const LID_B = "100000000000001@lid";
const PN_SIN_LID = "34600000009@s.whatsapp.net";
const GRUPO = "120363000000000001@g.us";
const LID_CHAT = "100000000000077@lid";

/** Almacén simulado: teléfono -> @lid conocido (sin red). */
function almacen(pares: Record<string, string>) {
  return vi.fn(async (telefono: string) => pares[telefono] ?? null);
}

describe("recolectarMapeosLid: solo los chats con número que el almacén ya conoce", () => {
  it("(i) un chat con número y @lid conocido produce el par teléfono ↔ @lid", async () => {
    const consultar = almacen({ [PN_A]: LID_A });

    const mapeos = await recolectarMapeosLid([PN_A], consultar);

    expect(mapeos).toEqual([{ telefono: PN_A, lid: LID_A }]);
  });

  it("(ii) sin @lid conocido no hay par y el resultado está vacío", async () => {
    const consultar = almacen({});

    const mapeos = await recolectarMapeosLid([PN_SIN_LID], consultar);

    expect(mapeos).toEqual([]);
    expect(consultar).toHaveBeenCalledWith(PN_SIN_LID);
  });

  it("(iii) un chat repetido en la lista se consulta y se envía una sola vez", async () => {
    const consultar = almacen({ [PN_A]: LID_A });

    const mapeos = await recolectarMapeosLid([PN_A, PN_A, PN_A], consultar);

    expect(mapeos).toEqual([{ telefono: PN_A, lid: LID_A }]);
    expect(consultar).toHaveBeenCalledTimes(1);
  });

  it("(iv) grupos, @lid y listas no se consultan: solo los números llegan al almacén", async () => {
    const consultar = almacen({ [PN_A]: LID_A });

    const mapeos = await recolectarMapeosLid([GRUPO, LID_CHAT, PN_A], consultar);

    expect(mapeos).toEqual([{ telefono: PN_A, lid: LID_A }]);
    expect(consultar).toHaveBeenCalledTimes(1);
    expect(consultar).not.toHaveBeenCalledWith(GRUPO);
    expect(consultar).not.toHaveBeenCalledWith(LID_CHAT);
  });

  it("(v) un resultado del almacén que no es @lid se descarta (no se guarda un número como LID)", async () => {
    const consultar = almacen({ [PN_A]: PN_B });

    const mapeos = await recolectarMapeosLid([PN_A], consultar);

    expect(mapeos).toEqual([]);
  });

  it("varios chats: cada número conocido aporta su par y los demás no", async () => {
    const consultar = almacen({ [PN_A]: LID_A, [PN_B]: LID_B });

    const mapeos = await recolectarMapeosLid([PN_A, PN_SIN_LID, PN_B], consultar);

    expect(mapeos).toEqual([
      { telefono: PN_A, lid: LID_A },
      { telefono: PN_B, lid: LID_B },
    ]);
  });
});

describe("enviarMapeosLid: sin pares no hay llamada al servidor; los lotes respetan el tope", () => {
  it("(ii) lista vacía: no se llama al envío", async () => {
    const enviar = vi.fn(async () => {});

    const enviados = await enviarMapeosLid([], enviar);

    expect(enviados).toBe(0);
    expect(enviar).not.toHaveBeenCalled();
  });

  it("parte la lista en lotes de LID_IDENTIDADES_LOTE_MAX y envía todos los pares una vez", async () => {
    const total = LID_IDENTIDADES_LOTE_MAX * 2 + 1;
    const mapeos = Array.from({ length: total }, (_, i) => ({ telefono: `${100000 + i}@s.whatsapp.net`, lid: `${900000 + i}@lid` }));
    const enviar = vi.fn(async (_lote: unknown) => {});

    const enviados = await enviarMapeosLid(mapeos, enviar);

    expect(enviados).toBe(total);
    expect(enviar.mock.calls.map(([lote]) => (lote as unknown[]).length)).toEqual([
      LID_IDENTIDADES_LOTE_MAX,
      LID_IDENTIDADES_LOTE_MAX,
      1,
    ]);
    expect((enviar.mock.calls.flatMap(([lote]) => lote as unknown[]))).toEqual(mapeos);
  });

  it("si un lote falla, lanza y no sigue con los siguientes (el llamador reintenta en la próxima resincronización)", async () => {
    const mapeos = Array.from({ length: LID_IDENTIDADES_LOTE_MAX + 1 }, (_, i) => ({ telefono: `${100000 + i}@s.whatsapp.net`, lid: `${900000 + i}@lid` }));
    const enviar = vi.fn(async () => {
      throw new Error("núcleo caído");
    });

    await expect(enviarMapeosLid(mapeos, enviar)).rejects.toThrow("núcleo caído");
    expect(enviar).toHaveBeenCalledTimes(1);
  });
});
