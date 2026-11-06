import type { Clock } from "@agency/core";
import type { InboundEventV1 } from "@agency/contracts";
import type { ProviderReceiptStatus } from "./status";

/** Subconjunto de fetch que usa el adaptador; permite inyectar un doble en pruebas. */
export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ status: number; text(): Promise<string> }>;

/** Secretos de nivel 1 que verifican webhooks (docs/06, sección 2.2). */
export interface CloudApiSecrets {
  /** `channel.cloud_api.app_secret`: clave HMAC de la aplicación de Meta. */
  appSecret: string;
  /** Token que el titular define al suscribir el webhook (hub.verify_token). */
  verifyToken: string;
}

export interface TemplateSpec {
  language: string;
  /** Número de parámetros de cuerpo que exige la plantilla aprobada. */
  bodyParams: number;
}

/** Destinatario resuelto desde la conversación por el composition root. */
export interface Recipient {
  /** wa_id del contacto, solo dígitos (formato de Meta, sin "+"). */
  waId: string;
  /** Último mensaje entrante del contacto; base de la ventana de 24 h. null si no hay ninguno. */
  lastInboundAt: Date | null;
}

export interface CloudApiConfig {
  organizationId: string;
  channelId: string;
  /** Identificador del número en Meta (metadata.phone_number_id). */
  phoneNumberId: string;
  /** Versión de Graph API. Sin valor por defecto: la fija el titular según la documentación vigente de Meta. */
  apiVersion: string;
  graphBaseUrl?: string;
  fetch: FetchLike;
  getAccessToken: () => Promise<string>;
  resolveRecipient: (conversationId: string) => Promise<Recipient | null>;
  templates?: Record<string, TemplateSpec>;
  clock?: Clock;
}

/** Actualización de estado de un mensaje saliente, derivada de un webhook de estado. */
export interface StatusUpdate {
  providerMessageId: string;
  status: ProviderReceiptStatus;
  occurredAt: string;
  recipientWaId: string;
  errorCode?: string;
}

export interface IgnoredItem {
  reason: string;
}

/**
 * Persistencia que usa el handler del webhook. Debe ser transaccional por evento:
 * si lanza, el handler responde 503 y Meta reintenta.
 * - saveInbound: idempotente por providerEventId; `inserted` es false si ya existía.
 * - applyStatus: debe aplicar `nextStatus` con CAS sobre la fila actual.
 */
export interface WebhookSink {
  saveInbound(event: InboundEventV1): Promise<{ inserted: boolean }>;
  applyStatus(update: StatusUpdate): Promise<void>;
}
