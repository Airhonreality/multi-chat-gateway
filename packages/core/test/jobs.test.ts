import { describe, expect, it } from "vitest";
import {
  DEFAULT_RETRY_POLICY,
  backoffDelayMs,
  dispatchMessage,
  relayOutbox,
  shouldRetry,
  type RetryPolicy,
} from "../src";
import {
  CHANNEL,
  FakeOutbox,
  FixedClock,
  MEMBERSHIP,
  ORG,
  ScriptedChannel,
  SequentialIds,
  T0,
  emptyPorts,
  newConversation,
  withUow,
} from "./fakes";

const POLICY: RetryPolicy = { maxAttempts: 3, baseDelayMs: 1_000, maxDelayMs: 8_000 };
const MIN = () => 0; // jitter mínimo: el retardo cae en la mitad inferior del tope
const MAX = () => 0.999_999; // jitter máximo: el retardo casi alcanza el tope

describe("backoffDelayMs: backoff exponencial con jitter", () => {
  it("crece como 2^(n-1) y queda en [tope/2, tope]", () => {
    expect(backoffDelayMs(1, POLICY, MAX)).toBe(1_000);
    expect(backoffDelayMs(2, POLICY, MAX)).toBe(2_000);
    expect(backoffDelayMs(3, POLICY, MAX)).toBe(4_000);
    expect(backoffDelayMs(1, POLICY, MIN)).toBe(500);
    expect(backoffDelayMs(3, POLICY, MIN)).toBe(2_000);
  });

  it("no supera maxDelayMs aunque el exponente lo haga", () => {
    expect(backoffDelayMs(10, POLICY, MAX)).toBe(8_000);
    expect(backoffDelayMs(10, POLICY, MIN)).toBe(4_000);
  });

  it("el jitter depende del azar inyectado y es reproducible", () => {
    // Intento 2: tope 2 000 ms, rango [1 000, 2 000]; con azar 0.25 cae en 1 250 ms.
    expect(backoffDelayMs(2, POLICY, () => 0.25)).toBe(1_250);
    expect(backoffDelayMs(2, POLICY, () => 0.25)).toBe(backoffDelayMs(2, POLICY, () => 0.25));
  });

  it("rechaza números de intento inválidos", () => {
    expect(() => backoffDelayMs(0, POLICY, MIN)).toThrow(RangeError);
    expect(() => backoffDelayMs(1.5, POLICY, MIN)).toThrow(RangeError);
  });

  it("la política por defecto del doc 03 es de 8 intentos", () => {
    expect(DEFAULT_RETRY_POLICY.maxAttempts).toBe(8);
  });
});

describe("shouldRetry: transitorio y con intentos restantes", () => {
  it("reintenta solo errores transitorios antes de agotar los intentos", () => {
    expect(shouldRetry(1, POLICY, true)).toBe(true);
    expect(shouldRetry(2, POLICY, true)).toBe(true);
    expect(shouldRetry(3, POLICY, true)).toBe(false);
    expect(shouldRetry(1, POLICY, false)).toBe(false);
  });
});

/** Relay con outbox sensible al reloj del caso de prueba. */
function setupRelay() {
  const clock = new FixedClock(T0);
  const outbox = new FakeOutbox(() => clock.now());
  const ports = withUow({ ...emptyPorts(), outbox });
  const ids = new SequentialIds();
  const deps = { ...ports, clock, ids, retry: POLICY, random: MIN };
  const conv = newConversation({ channelId: CHANNEL, lastInboundAt: new Date(T0.getTime() - 3_600_000) });
  return { clock, ports, deps, conv };
}

async function queueOne(deps: ReturnType<typeof setupRelay>["deps"], conversationId: string) {
  const res = await dispatchMessage(
    {
      organizationId: ORG,
      conversationId,
      intent: { kind: "text", text: "Su pedido está listo" },
      actor: "human",
      expectedVersion: null,
      actorMembershipId: MEMBERSHIP,
    },
    deps,
  );
  if (!res.ok || res.value.messageId === null) throw new Error("no se encoló");
  return res.value.messageId;
}

describe("relayOutbox: reintentos transitorios y estado dead", () => {
  it("un error transitorio reprograma el elemento con backoff medido en el reloj inyectado", async () => {
    const { clock, ports, deps, conv } = setupRelay();
    await ports.conversations.save(conv);
    const messageId = await queueOne(deps, conv.id);
    await ports.conversations.save(conv);
    const channel = new ScriptedChannel();
    channel.script = ["transient"];

    const first = await relayOutbox({ workerId: "w", limit: 10 }, { ...deps, channel: channel as never });
    expect(first).toEqual({ ok: true, value: { claimed: 1, sent: 0, unknown: 0, failed: 0 } });

    const item = [...ports.outbox.items.values()][0]!;
    expect(item).toMatchObject({ status: "retry", attempts: 1 });
    expect(item.nextAttemptAt.getTime()).toBe(T0.getTime() + 500);
    expect(await ports.messages.findById(messageId, ORG)).toMatchObject({ status: "sending" });

    // Antes del vencimiento no se reclama; tras avanzar el reloj sí.
    const early = await relayOutbox({ workerId: "w", limit: 10 }, { ...deps, channel: channel as never });
    expect(early.ok && early.value.claimed).toBe(0);
    clock.advanceHours(1 / 3_600);
    const later = await relayOutbox({ workerId: "w", limit: 10 }, { ...deps, channel: channel as never });
    expect(later.ok && later.value.claimed).toBe(1);
    expect(later.ok && later.value.sent).toBe(1);
    expect(await ports.messages.findById(messageId, ORG)).toMatchObject({ status: "sent" });
    expect([...ports.outbox.items.values()][0]?.status).toBe("done");
  });

  it("tras agotar los intentos transitorios el mensaje queda failed y el elemento dead", async () => {
    const { clock, ports, deps, conv } = setupRelay();
    await ports.conversations.save(conv);
    const messageId = await queueOne(deps, conv.id);
    const channel = new ScriptedChannel();
    channel.script = ["transient", "transient", "transient"];

    for (let round = 0; round < POLICY.maxAttempts; round++) {
      clock.advanceHours(1 / 3_600); // 1 s basta para vencer cualquier retardo de esta política
      await relayOutbox({ workerId: "w", limit: 10 }, { ...deps, channel: channel as never });
    }

    const item = [...ports.outbox.items.values()][0]!;
    expect(item).toMatchObject({ status: "dead", attempts: POLICY.maxAttempts - 1 });
    expect(await ports.messages.findById(messageId, ORG)).toMatchObject({
      status: "failed",
      error: { code: "TRANSIENT" },
    });
    expect(channel.sent).toHaveLength(POLICY.maxAttempts);

    // Un elemento dead no vuelve a enviarse.
    clock.advanceHours(1);
    const after = await relayOutbox({ workerId: "w", limit: 10 }, { ...deps, channel: channel as never });
    expect(after.ok && after.value.claimed).toBe(0);
    expect(channel.sent).toHaveLength(POLICY.maxAttempts);
  });

  it("el backoff crece entre intentos sucesivos", async () => {
    const { clock, ports, deps, conv } = setupRelay();
    await ports.conversations.save(conv);
    await queueOne(deps, conv.id);
    const channel = new ScriptedChannel();
    channel.script = ["transient", "transient"];

    await relayOutbox({ workerId: "w", limit: 10 }, { ...deps, channel: channel as never });
    const firstDue = [...ports.outbox.items.values()][0]!.nextAttemptAt.getTime();
    clock.advanceHours(1 / 3_600);
    await relayOutbox({ workerId: "w", limit: 10 }, { ...deps, channel: channel as never });
    const secondDue = [...ports.outbox.items.values()][0]!.nextAttemptAt.getTime();
    expect(secondDue - clock.now().getTime()).toBeGreaterThan(firstDue - T0.getTime());
  });

  it("un error permanente no reintenta: failed y dead de inmediato", async () => {
    const { ports, deps, conv } = setupRelay();
    await ports.conversations.save(conv);
    await queueOne(deps, conv.id);
    const channel = new ScriptedChannel();
    channel.script = ["permanent"];
    await relayOutbox({ workerId: "w", limit: 10 }, { ...deps, channel: channel as never });
    expect([...ports.outbox.items.values()][0]?.status).toBe("dead");
    expect(channel.sent).toHaveLength(1);
  });
});

describe("relayOutbox: proceso caído con lease vencido", () => {
  it("si el worker murió con el mensaje en sending, el reclamo recuperado no reenvía: queda desconocido", async () => {
    const { ports, deps, conv } = setupRelay();
    await ports.conversations.save(conv);
    const messageId = await queueOne(deps, conv.id);
    // El worker caído pasó el mensaje a sending, reclamó el item con un lease ya vencido y murió antes de enviar.
    await ports.messages.updateStatus(messageId, ORG, "sending");
    await ports.outbox.claimPending(10, "worker-caido", 0);

    const channel = new ScriptedChannel();
    const res = await relayOutbox({ workerId: "w-2", limit: 10 }, { ...deps, channel: channel as never });
    expect(res).toEqual({ ok: true, value: { claimed: 1, sent: 0, unknown: 1, failed: 0 } });
    expect(channel.sent).toHaveLength(0);
    expect(await ports.messages.findById(messageId, ORG)).toMatchObject({ status: "unknown" });
    expect([...ports.outbox.items.values()][0]?.status).toBe("done");
  });

  it("si el worker murió antes de marcar el mensaje, el reclamo recuperado lo envía una sola vez", async () => {
    const { ports, deps, conv } = setupRelay();
    await ports.conversations.save(conv);
    const messageId = await queueOne(deps, conv.id);
    await ports.outbox.claimPending(10, "worker-caido", 0); // el mensaje sigue en queued

    const channel = new ScriptedChannel();
    const res = await relayOutbox({ workerId: "w-2", limit: 10 }, { ...deps, channel: channel as never });
    expect(res).toEqual({ ok: true, value: { claimed: 1, sent: 1, unknown: 0, failed: 0 } });
    expect(channel.sent).toHaveLength(1);
    expect(await ports.messages.findById(messageId, ORG)).toMatchObject({ status: "sent" });
  });
});

describe("relayOutbox: kick al reintento (B5)", () => {
  it("un fallo transitorio emite outbox.kick a la hora del reintento; un envío correcto no emite", async () => {
    const { ports, deps, conv } = setupRelay();
    await ports.conversations.save(conv);
    await queueOne(deps, conv.id);
    const emitidos: Array<{ name: string; at?: Date }> = [];
    const jobs = { emit: async (e: { name: string; at?: Date }) => void emitidos.push(e) };
    const channel = new ScriptedChannel();
    channel.script = ["transient"];
    await relayOutbox({ workerId: "w", limit: 10 }, { ...deps, jobs, channel: channel as never });
    expect(emitidos).toHaveLength(1);
    expect(emitidos[0]).toMatchObject({ name: "outbox.kick", at: new Date(T0.getTime() + 500) });

    await queueOne(deps, conv.id);
    channel.script = ["ok"];
    await relayOutbox({ workerId: "w", limit: 10 }, { ...deps, jobs, channel: channel as never });
    expect(emitidos).toHaveLength(1);
  });

  it("si el puerto de trabajos falla, el relay sigue y el reintento queda programado", async () => {
    const { ports, deps, conv } = setupRelay();
    await ports.conversations.save(conv);
    await queueOne(deps, conv.id);
    const jobs = { emit: async () => Promise.reject(new Error("inngest caído")) };
    const channel = new ScriptedChannel();
    channel.script = ["transient"];
    const res = await relayOutbox({ workerId: "w", limit: 10 }, { ...deps, jobs, channel: channel as never });
    expect(res).toEqual({ ok: true, value: { claimed: 1, sent: 0, unknown: 0, failed: 0 } });
    expect([...ports.outbox.items.values()][0]).toMatchObject({ status: "retry", attempts: 1 });
  });
});
