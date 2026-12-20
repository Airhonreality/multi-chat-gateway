import { describe, expect, it, vi } from "vitest";
import { Gateway } from "../src/gateway";
import type { HistoryService } from "../src/history/service";
import type { BaileysClient, IncomingMessage } from "../src/socket";
import { CHANNEL, GROUP, ORG, makeHarness } from "./helpers";

/**
 * Unidad 2h del lado del gateway (D84). El participante de un grupo que llega con @lid busca su nombre guardado bajo su JID
 * y bajo su teléfono alternativo (`alternateJid`, unidad 2g), con la misma regla que los chats (nombreDelEntrante). Gana el de
 * rango mayor; con el mismo rango, la marca más reciente (DP2), en cualquier orden de guardado. Sin nombre bajo ninguno, el
 * participante va como antes. Datos sintéticos.
 */

/** Participante @lid sintético. Su nombre guardado puede estar bajo este JID o bajo su teléfono alternativo. */
const LID = "200000000000002@lid";
const TELEFONO = "5215500000002@s.whatsapp.net";
/** Tiempo del mensaje en segundos, como lo entrega WhatsApp. */
const SEG_MENSAJE = 1_760_000_000;
const MARCA_MENSAJE = SEG_MENSAJE * 1000;
/** Marcas de los nombres guardados, anterior y posterior al mensaje. Sirven para los empates de rango. */
const MARCA_ANTERIOR = MARCA_MENSAJE - 120_000;
const MARCA_POSTERIOR = MARCA_MENSAJE + 120_000;
/** Marca de una agenda captada con el reloj de la tienda de la prueba (makeHarness). */
const RELOJ = 1_750_000_000_000;

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

type Fuente = "address_book" | "push_name";

function setup(history: HistoryService, resolvePn: (lid: string) => Promise<string | null>) {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const core = { postInbound: vi.fn().mockResolvedValue(undefined), postHealth: vi.fn().mockResolvedValue(undefined) };
  const client = {
    handlers: {} as Record<string, unknown>,
    isConnected: false,
    qrCode: "",
    isStopping: false,
    resolvePn: vi.fn(resolvePn),
  };
  new Gateway(
    { organizationId: ORG, channelId: CHANNEL } as never,
    logger as never,
    client as unknown as BaileysClient,
    core as never,
    {} as never,
    history,
  );
  const onMessage = client.handlers.onMessage as (m: IncomingMessage) => void;
  return { core, client, logger, onMessage };
}

/** Mensaje de texto de un grupo escrito por el participante @lid. `pushName` null = sin pushName real. */
function mensajeDeGrupo(pushName: string | null, id: string): IncomingMessage {
  return { jid: GROUP, participant: LID, text: "hola", id, timestamp: SEG_MENSAJE, pushName, fromMe: false };
}

/** Primer evento que el gateway envía al núcleo. */
function primerEvento(core: { postInbound: { mock: { calls: unknown[][] } } }): Record<string, unknown> {
  return core.postInbound.mock.calls[0]?.[0] as Record<string, unknown>;
}

describe("participante @lid: su nombre guardado bajo el teléfono alternativo llega al evento (unidad 2h, D84)", () => {
  it("(a) una agenda guardada solo bajo el teléfono alternativo llega al evento con su rango y su marca", async () => {
    const h = makeHarness();
    h.service.captureContacts([{ jid: TELEFONO, name: "Carla agenda", source: "address_book", marca: RELOJ }]);
    const { core, client, onMessage } = setup(h.service, async () => TELEFONO);

    onMessage(mensajeDeGrupo(null, "H-a"));
    await flush();

    expect(client.resolvePn).toHaveBeenCalledWith(LID);
    expect(primerEvento(core)).toMatchObject({
      externalContactId: GROUP,
      participant: { jid: LID, alternateJid: TELEFONO, displayName: "Carla agenda", displayNameRango: 3, displayNameMarca: RELOJ },
    });
  });

  it("(a2) un pushName guardado solo bajo el teléfono, más reciente que el del mensaje, gana con rango 1 y su marca", async () => {
    const h = makeHarness();
    h.service.captureContacts([{ jid: TELEFONO, name: "Carla wa nueva", source: "push_name", marca: MARCA_POSTERIOR }]);
    const { core, onMessage } = setup(h.service, async () => TELEFONO);

    onMessage(mensajeDeGrupo("Carla wa vieja", "H-a2"));
    await flush();

    expect(primerEvento(core)).toMatchObject({
      participant: {
        jid: LID,
        alternateJid: TELEFONO,
        displayName: "Carla wa nueva",
        displayNameRango: 1,
        displayNameMarca: MARCA_POSTERIOR,
      },
    });
  });

  it("(b) un nombre guardado bajo el @lid llega como antes, con su rango y su marca", async () => {
    const h = makeHarness();
    h.service.captureContacts([{ jid: LID, name: "Carla lid agenda", source: "address_book", marca: RELOJ }]);
    const { core, onMessage } = setup(h.service, async () => TELEFONO);

    onMessage(mensajeDeGrupo(null, "H-b"));
    await flush();

    expect(primerEvento(core)).toMatchObject({
      participant: { jid: LID, alternateJid: TELEFONO, displayName: "Carla lid agenda", displayNameRango: 3, displayNameMarca: RELOJ },
    });
  });

  it("(b2) sin mapeo conocido no se busca el teléfono: solo cuenta lo guardado bajo el @lid", async () => {
    const h = makeHarness();
    h.service.captureContacts([{ jid: TELEFONO, name: "Carla agenda", source: "address_book", marca: RELOJ }]);
    const { core, onMessage } = setup(h.service, async () => null);

    onMessage(mensajeDeGrupo(null, "H-b2"));
    await flush();

    expect(primerEvento(core).participant).toEqual({ jid: LID, displayName: null });
  });

  it("(b3) si la consulta del mapeo falla, el nombre guardado bajo el @lid llega igual y queda aviso", async () => {
    const h = makeHarness();
    h.service.captureContacts([{ jid: LID, name: "Carla lid agenda", source: "address_book", marca: RELOJ }]);
    const { core, logger, onMessage } = setup(h.service, async () => {
      throw new Error("almacén de mapeos no disponible");
    });

    onMessage(mensajeDeGrupo(null, "H-b3"));
    await flush();

    expect(primerEvento(core).participant).toMatchObject({ jid: LID, displayName: "Carla lid agenda", displayNameRango: 3, displayNameMarca: RELOJ });
    expect(primerEvento(core).participant).not.toHaveProperty("alternateJid");
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ error: expect.any(String) }), "gateway.lid_resolve_failed");
  });
});

/** Filas de la regla de DP2 con nombre bajo los dos identificadores. Cada una tiene un único ganador esperado. */
interface Guardado {
  name: string;
  source: Fuente;
  marca: number;
}
interface FilaDeRegla {
  caso: string;
  lid: Guardado;
  telefono: Guardado;
  esperado: { displayName: string; rango: number; marca: number };
}

const FILAS_DE_REGLA: FilaDeRegla[] = [
  {
    caso: "rango mayor bajo el teléfono (agenda) frente a un pushName bajo el @lid más reciente",
    lid: { name: "Carla lid", source: "push_name", marca: MARCA_POSTERIOR },
    telefono: { name: "Carla agenda", source: "address_book", marca: MARCA_ANTERIOR },
    esperado: { displayName: "Carla agenda", rango: 3, marca: MARCA_ANTERIOR },
  },
  {
    caso: "rango mayor bajo el @lid (agenda) frente a un pushName bajo el teléfono más reciente",
    lid: { name: "Carla lid agenda", source: "address_book", marca: MARCA_ANTERIOR },
    telefono: { name: "Carla tel", source: "push_name", marca: MARCA_POSTERIOR },
    esperado: { displayName: "Carla lid agenda", rango: 3, marca: MARCA_ANTERIOR },
  },
  {
    caso: "mismo rango (pushName): gana el teléfono por tener la marca más reciente",
    lid: { name: "Carla lid", source: "push_name", marca: MARCA_ANTERIOR },
    telefono: { name: "Carla tel", source: "push_name", marca: MARCA_POSTERIOR },
    esperado: { displayName: "Carla tel", rango: 1, marca: MARCA_POSTERIOR },
  },
  {
    caso: "mismo rango (pushName): gana el @lid por tener la marca más reciente",
    lid: { name: "Carla lid", source: "push_name", marca: MARCA_POSTERIOR },
    telefono: { name: "Carla tel", source: "push_name", marca: MARCA_ANTERIOR },
    esperado: { displayName: "Carla lid", rango: 1, marca: MARCA_POSTERIOR },
  },
];

describe("participante @lid con nombre bajo los dos: gana la regla de DP2 en cualquier orden de guardado (unidad 2h, D84)", () => {
  FILAS_DE_REGLA.forEach((fila, indice) => {
    for (const primero of ["lid", "telefono"] as const) {
      const orden = primero === "lid" ? "primero el @lid" : "primero el teléfono";
      it(`(c) ${fila.caso}; guardado ${orden}`, async () => {
        const h = makeHarness();
        const entradaLid = { jid: LID, name: fila.lid.name, source: fila.lid.source, marca: fila.lid.marca };
        const entradaTelefono = { jid: TELEFONO, name: fila.telefono.name, source: fila.telefono.source, marca: fila.telefono.marca };
        // Dos capturas separadas, en el orden indicado: el orden de llegada de los nombres no puede cambiar el resultado.
        const orden2 = primero === "lid" ? [entradaLid, entradaTelefono] : [entradaTelefono, entradaLid];
        for (const entrada of orden2) h.service.captureContacts([entrada]);
        const { core, onMessage } = setup(h.service, async () => TELEFONO);

        // El mensaje va sin pushName para que solo compitan los nombres guardados.
        onMessage(mensajeDeGrupo(null, `H-c-${indice}-${primero}`));
        await flush();

        expect(primerEvento(core)).toMatchObject({
          participant: {
            jid: LID,
            alternateJid: TELEFONO,
            displayName: fila.esperado.displayName,
            displayNameRango: fila.esperado.rango,
            displayNameMarca: fila.esperado.marca,
          },
        });
      });
    }
  });

  it("(c5) el pushName del mensaje compite con la agenda del teléfono: gana la agenda por rango, aunque el pushName sea más reciente", async () => {
    const h = makeHarness();
    h.service.captureContacts([{ jid: TELEFONO, name: "Carla agenda", source: "address_book", marca: MARCA_ANTERIOR }]);
    const { core, onMessage } = setup(h.service, async () => TELEFONO);

    // El pushName del mensaje (rango 1, marca del mensaje) es más reciente que la agenda, pero la agenda tiene más rango.
    onMessage(mensajeDeGrupo("Carla wa", "H-c5"));
    await flush();

    expect(primerEvento(core)).toMatchObject({
      participant: { jid: LID, alternateJid: TELEFONO, displayName: "Carla agenda", displayNameRango: 3, displayNameMarca: MARCA_ANTERIOR },
    });
  });

  it("(d) sin nombre real bajo el @lid ni bajo el teléfono, el participante va sin nombre, sin rango ni marca, como antes", async () => {
    const h = makeHarness();
    const { core, onMessage } = setup(h.service, async () => TELEFONO);

    onMessage(mensajeDeGrupo(null, "H-d"));
    await flush();

    expect(primerEvento(core).participant).toEqual({ jid: LID, alternateJid: TELEFONO, displayName: null });
  });
});
