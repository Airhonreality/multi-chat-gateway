import { describe, expect, it } from "vitest";
import { channelIdentityId, reconciliarFijados, type UseCaseResult } from "../src";
import { CHANNEL, FixedClock, ORG, SequentialIds, T0, emptyPorts, newConversation } from "./fakes";

/*
 * Reconciliación de fijados tras una instantánea completa de WhatsApp (R3). La lista que llega es completa: una
 * conversación del canal con fijado que no está en la lista se desfija; las demás no se tocan. Idempotente.
 */

const OTRO_CANAL = "55555555-5555-4555-8555-555555555555";
const JID_A = "34600000001@s.whatsapp.net";
const JID_B = "34600000002@s.whatsapp.net";
const JID_C = "34600000003@s.whatsapp.net";
const FIJADO_A = new Date(1_900_000_000_000);
const FIJADO_B = new Date(1_900_000_100_000);

function ok<T>(r: UseCaseResult<T>): T {
  if (!r.ok) throw new Error(`caso de uso falló: ${r.error.code}`);
  return r.value;
}

function setup() {
  const ports = emptyPorts();
  const deps = { ...ports, clock: new FixedClock(T0), ids: new SequentialIds() };
  return { ports, deps };
}

let contador = 0;
function conversacion(jid: string, over: Parameters<typeof newConversation>[0] = {}) {
  contador += 1;
  const id = `b0000000-0000-4000-8000-${String(contador).padStart(12, "0")}`;
  return newConversation({ id, identityId: channelIdentityId(ORG, jid), ...over });
}

async function fijadoDe(ports: ReturnType<typeof setup>["ports"], jid: string, channelId = CHANNEL) {
  const conv = await ports.conversations.findByChannelIdentity(channelId, channelIdentityId(ORG, jid));
  return conv?.pinnedAt ?? null;
}

describe("reconciliarFijados (R3): la instantánea completa manda sobre los fijados guardados", () => {
  it("(i) con fijados A y B y una instantánea completa que solo trae A: B se desfija y A sigue fijado", async () => {
    const { ports, deps } = setup();
    await ports.conversations.save(conversacion(JID_A, { pinnedAt: FIJADO_A }));
    await ports.conversations.save(conversacion(JID_B, { pinnedAt: FIJADO_B }));

    const r = ok(await reconciliarFijados({ organizationId: ORG, channelId: CHANNEL, chatJids: [JID_A] }, deps));

    expect(r).toEqual({ desfijados: 1 });
    expect(await fijadoDe(ports, JID_B)).toBeNull();
    expect(await fijadoDe(ports, JID_A)).toEqual(FIJADO_A);
  });

  it("(ii) si la lectura de los fijados falla, no se escribe nada (todo o nada)", async () => {
    const { ports, deps } = setup();
    await ports.conversations.save(conversacion(JID_A, { pinnedAt: FIJADO_A }));
    await ports.conversations.save(conversacion(JID_B, { pinnedAt: FIJADO_B }));
    ports.conversations.listPinnedByChannel = async () => {
      throw new Error("base no disponible");
    };

    await expect(reconciliarFijados({ organizationId: ORG, channelId: CHANNEL, chatJids: [JID_A] }, deps)).rejects.toThrow(
      "base no disponible",
    );
    expect(await fijadoDe(ports, JID_B)).toEqual(FIJADO_B);
    expect(await fijadoDe(ports, JID_A)).toEqual(FIJADO_A);
  });

  it("una lista vacía es una instantánea completa válida: desfija lo guardado del canal", async () => {
    const { ports, deps } = setup();
    await ports.conversations.save(conversacion(JID_A, { pinnedAt: FIJADO_A }));
    const r = ok(await reconciliarFijados({ organizationId: ORG, channelId: CHANNEL, chatJids: [] }, deps));
    expect(r).toEqual({ desfijados: 1 });
    expect(await fijadoDe(ports, JID_A)).toBeNull();
  });

  it("(iii) idempotente: aplicar la misma instantánea dos veces da el mismo resultado y la segunda no desfija nada", async () => {
    const { ports, deps } = setup();
    await ports.conversations.save(conversacion(JID_A, { pinnedAt: FIJADO_A }));
    await ports.conversations.save(conversacion(JID_B, { pinnedAt: FIJADO_B }));
    const entrada = { organizationId: ORG, channelId: CHANNEL, chatJids: [JID_A] };

    const primera = ok(await reconciliarFijados(entrada, deps));
    const trasPrimera = [await fijadoDe(ports, JID_A), await fijadoDe(ports, JID_B)];
    const segunda = ok(await reconciliarFijados(entrada, deps));

    expect(primera).toEqual({ desfijados: 1 });
    expect(segunda).toEqual({ desfijados: 0 });
    expect([await fijadoDe(ports, JID_A), await fijadoDe(ports, JID_B)]).toEqual(trasPrimera);
  });

  it("(iv) un canal distinto no se toca, aunque su conversación tenga fijado y no esté en la lista", async () => {
    const { ports, deps } = setup();
    await ports.conversations.save(conversacion(JID_A, { pinnedAt: FIJADO_A }));
    await ports.conversations.save(conversacion(JID_B, { channelId: OTRO_CANAL, pinnedAt: FIJADO_B }));
    await ports.conversations.save(conversacion(JID_C, { pinnedAt: FIJADO_B }));

    ok(await reconciliarFijados({ organizationId: ORG, channelId: CHANNEL, chatJids: [JID_A] }, deps));

    expect(await fijadoDe(ports, JID_B, OTRO_CANAL)).toEqual(FIJADO_B);
    expect(await fijadoDe(ports, JID_C)).toBeNull();
  });

  it("no toca conversaciones sin fijado ni cambia la versión de las que se desfijan", async () => {
    const { ports, deps } = setup();
    const fijada = conversacion(JID_B, { pinnedAt: FIJADO_B, version: 4 });
    await ports.conversations.save(fijada);
    await ports.conversations.save(conversacion(JID_A, { pinnedAt: null, version: 7 }));

    ok(await reconciliarFijados({ organizationId: ORG, channelId: CHANNEL, chatJids: [] }, deps));

    const despues = await ports.conversations.findByChannelIdentity(CHANNEL, channelIdentityId(ORG, JID_B));
    expect(despues?.pinnedAt).toBeNull();
    expect(despues?.version).toBe(4);
    const sinFijar = await ports.conversations.findByChannelIdentity(CHANNEL, channelIdentityId(ORG, JID_A));
    expect(sinFijar?.version).toBe(7);
  });
});
