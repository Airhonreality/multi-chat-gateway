import type { RealtimeEventV1 } from "@agency/contracts";
import type { AblyClientLike } from "../src/client";

export const ORG_A = "11111111-1111-4111-8111-111111111111";
export const ORG_B = "22222222-2222-4222-8222-222222222222";
export const CONV_A1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
export const CONV_B1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";

/** Clave de prueba: no es real. Las pruebas comprueban que nunca sale en publicaciones ni tokens. */
export const FAKE_API_KEY = "fakeapp.fakekey:FAKE-SECRET-VALUE-0123456789";

export interface PublishCall {
  channel: string;
  name: string;
  data: unknown;
}

export interface FakeAbly extends AblyClientLike {
  publishes: PublishCall[];
  tokenParams: Array<{ capability: string; ttl: number }>;
  failPublishWith: Error | null;
  failTokenWith: Error | null;
}

/**
 * Cliente de Ably simulado. Registra las llamadas y firma TokenRequests falsos sin clave.
 * Puede fallar a propósito con un error que cita la clave, para probar la redacción.
 */
export function fakeAbly(): FakeAbly {
  const fake: FakeAbly = {
    publishes: [],
    tokenParams: [],
    failPublishWith: null,
    failTokenWith: null,
    async publish(channel, name, data) {
      if (fake.failPublishWith) throw fake.failPublishWith;
      fake.publishes.push({ channel, name, data });
    },
    async createTokenRequest(params) {
      if (fake.failTokenWith) throw fake.failTokenWith;
      fake.tokenParams.push({ ...params });
      return { keyName: "fakeapp.fakekey", capability: params.capability, ttl: params.ttl, mac: "FAKE-MAC", nonce: "nonce-0123456789abcdef", timestamp: 0 };
    },
  };
  return fake;
}

export function event(overrides: Partial<RealtimeEventV1> = {}): RealtimeEventV1 {
  return {
    v: 1,
    type: "message.created",
    organizationId: ORG_A,
    conversationId: CONV_A1,
    seq: 7,
    correlationId: "corr-1",
    emittedAt: "2026-11-06T12:00:00.000Z",
    payload: { body: "hola" },
    ...overrides,
  };
}
