import type { InboundEventV1 } from "@agency/contracts";
import { CloudApiChannel } from "../src/channel";
import { computeSignature } from "../src/signature";
import type { CloudApiConfig, CloudApiSecrets, FetchLike, StatusUpdate, WebhookSink } from "../src/types";

/* Valores de prueba obviamente falsos. Ningún valor aquí es una credencial real. */
export const TEST_SECRETS: CloudApiSecrets = {
  appSecret: "APP-SECRET-FALSO-SOLO-PRUEBAS",
  verifyToken: "VERIFY-TOKEN-FALSO-SOLO-PRUEBAS",
};

export const ORG_ID = "00000000-0000-4000-8000-0000000000a1";
export const CHANNEL_ID = "00000000-0000-4000-8000-0000000000c1";
export const PHONE_NUMBER_ID = "100000000000001";
export const CONVERSATION_ID = "00000000-0000-4000-8000-0000000000d1";
/** Reloj fijo: la ventana de 24 h se evalúa contra esta fecha. */
export const NOW = new Date("2026-11-05T12:00:00.000Z");

export interface FakeCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

/** Doble de fetch que responde con un estado y cuerpo fijos y registra las llamadas. */
export function fakeFetch(status: number, body: unknown, calls: FakeCall[] = []): FetchLike {
  return async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: JSON.parse(init.body) });
    const text = typeof body === "string" ? body : JSON.stringify(body);
    return { status, text: async () => text };
  };
}

/** Doble de fetch que simula un fallo de red (sin respuesta). */
export function throwingFetch(): FetchLike {
  return async () => {
    throw new TypeError("fallo de red simulado");
  };
}

export interface MakeConfigOptions {
  fetch?: FetchLike;
  lastInboundAt?: Date | null;
  recipientWaId?: string;
  templates?: CloudApiConfig["templates"];
}

export function makeConfig(opts: MakeConfigOptions = {}): CloudApiConfig {
  const lastInboundAt = opts.lastInboundAt === undefined ? new Date(NOW.getTime() - 60 * 60 * 1000) : opts.lastInboundAt;
  const cfg: CloudApiConfig = {
    organizationId: ORG_ID,
    channelId: CHANNEL_ID,
    phoneNumberId: PHONE_NUMBER_ID,
    apiVersion: "vTEST",
    graphBaseUrl: "https://graph.invalid",
    fetch: opts.fetch ?? fakeFetch(200, { messages: [{ id: "wamid.FICTICIO_ENVIO_0001" }] }),
    getAccessToken: async () => "TOKEN-FALSO-SOLO-PRUEBAS",
    resolveRecipient: async () => ({ waId: opts.recipientWaId ?? "5550000001", lastInboundAt }),
    clock: { now: () => new Date(NOW.getTime()) },
  };
  if (opts.templates !== undefined) cfg.templates = opts.templates;
  return cfg;
}

export function makeChannel(opts: MakeConfigOptions = {}): CloudApiChannel {
  return new CloudApiChannel(makeConfig(opts));
}

/** Firma un cuerpo con el App Secret de prueba, como lo haría Meta. */
export function signed(body: string | Uint8Array, secret = TEST_SECRETS.appSecret): Record<string, string> {
  return { "x-hub-signature-256": computeSignature(secret, body) };
}

/** Sink en memoria con deduplicación por providerEventId y registro de estados aplicados. */
export class MemorySink implements WebhookSink {
  readonly events = new Map<string, InboundEventV1>();
  readonly statuses: StatusUpdate[] = [];
  /** Si se activa, las operaciones lanzan como si la base estuviera caída. */
  down = false;
  /** Si es un número, falla después de guardar tantos eventos (simula caída a mitad de lote). */
  failAfter: number | null = null;
  private saved = 0;

  async saveInbound(event: InboundEventV1): Promise<{ inserted: boolean }> {
    if (this.down) throw new Error("base no disponible");
    if (this.failAfter !== null && this.saved >= this.failAfter) throw new Error("base cayó a mitad de lote");
    this.saved += 1;
    if (this.events.has(event.providerEventId)) return { inserted: false };
    this.events.set(event.providerEventId, event);
    return { inserted: true };
  }

  async applyStatus(update: StatusUpdate): Promise<void> {
    if (this.down) throw new Error("base no disponible");
    this.statuses.push(update);
  }
}

/** Lee un fixture JSON por nombre base (sin extensión). */
export async function loadFixture(name: string): Promise<string> {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const path = fileURLToPath(new URL(`../fixtures/${name}.json`, import.meta.url));
  return readFileSync(path, "utf8");
}
