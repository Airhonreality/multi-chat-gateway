import { z } from "zod";
import type {
  ChannelCapabilities,
  ChannelProvider,
  InboundEventV1,
  OutboundMessageV1,
  RealtimeEventV1,
} from "@agency/contracts";

export type Result<T, E = Error> =
  | { ok: true; value: T }
  | { ok: false; error: E };

export const ok = <T, E = Error>(value: T): Result<T, E> => ({ ok: true, value });
export const err = <T, E = Error>(error: E): Result<T, E> => ({ ok: false, error });

export interface ChannelSecrets {}
export interface SendContext {
  organizationId: string;
  conversationId: string;
  actor: "human" | "ai";
  expectedVersion?: number | null;
}

export interface ChannelPort {
  readonly id: ChannelProvider;
  readonly capabilities: ChannelCapabilities;
  verifyInbound(
    req: { headers: Record<string, string>; body: string },
    secrets: ChannelSecrets,
  ): { ok: true } | { ok: false; code: string };
  parseInbound(payload: unknown): {
    ok: true;
    events: InboundEventV1[];
  } | { ok: false; errors: z.ZodIssue[] };
  send(
    msg: OutboundMessageV1,
    ctx: SendContext,
  ): Promise<{ ok: true; value: { providerMessageId: string | null } } | { ok: false; error: { code: string; message: string; retryable: boolean } }>;
  sendTyping?(conversationRef: string, on: boolean): Promise<void>;
  fetchStatus?(providerMessageId: string): Promise<Result<string, string>>;
}

export interface LLMPort {
  generateStructured<T>(args: {
    role: string;
    schema: z.ZodType<T>;
    messages: Array<{ role: string; content: string }>;
    tools?: Array<{ name: string; parameters: z.ZodType<any> }>;
  }): Promise<Result<T, { code: string; message: string }>>;
}

export interface DataSourcePort {
  introspect(config: unknown): Promise<Result<unknown, { code: string; message: string }>>;
  pull(config: unknown, cursor: unknown | null): AsyncIterable<unknown>;
  healthcheck(config: unknown): Promise<Result<true, { code: string; message: string }>>;
}

export interface RealtimePort {
  publish(channel: string, event: RealtimeEventV1): Promise<void>;
  issueToken(principal: { organizationId: string; membershipId?: string }): Promise<{ token: string; channel: string }>;
}

export interface JobPort {
  emit(event: { id: string; name: string; data: unknown }): Promise<void>;
}

export interface SecretsPort {
  get(ref: { organizationId: string; name: string }): Promise<string>;
}

export interface Clock {
  now(): Date;
}

export interface IdGenerator {
  next(): string;
}

export interface Principal {
  organizationId: string;
  membershipId?: string;
  role?: string;
}
