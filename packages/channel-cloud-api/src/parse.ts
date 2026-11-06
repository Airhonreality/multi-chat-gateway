import { z } from "zod";
import type { InboundEventV1 } from "@agency/contracts";
import type { CloudApiConfig, IgnoredItem, StatusUpdate } from "./types";
import type { ProviderReceiptStatus } from "./status";

/* ------------------------------------------------------------------ */
/*  Esquemas del webhook de Meta (campos que usa el adaptador)          */
/* ------------------------------------------------------------------ */

const IdText = z.object({ id: z.string().min(1), title: z.string() });

const MediaPayload = z.object({
  id: z.string().min(1),
  mime_type: z.string().optional(),
  caption: z.string().optional(),
});

const MetaMessage = z
  .object({
    from: z.string().min(1),
    id: z.string().min(1),
    timestamp: z.string().regex(/^\d+$/),
    type: z.string().min(1),
    text: z.object({ body: z.string() }).optional(),
    image: MediaPayload.optional(),
    audio: MediaPayload.optional(),
    video: MediaPayload.optional(),
    document: MediaPayload.optional(),
    location: z
      .object({
        latitude: z.number(),
        longitude: z.number(),
        name: z.string().optional(),
        address: z.string().optional(),
      })
      .optional(),
    interactive: z
      .object({
        type: z.string(),
        button_reply: IdText.optional(),
        list_reply: IdText.optional(),
      })
      .optional(),
    button: z.object({ payload: z.string(), text: z.string() }).optional(),
  })
  .superRefine((m, ctx) => {
    if (m.type === "text" && !m.text) {
      ctx.addIssue({ code: "custom", message: "type=text sin objeto text", path: ["text"] });
    }
  });

const MetaStatus = z.object({
  id: z.string().min(1),
  status: z.string().min(1),
  timestamp: z.string().regex(/^\d+$/),
  recipient_id: z.string().min(1),
  errors: z.array(z.object({ code: z.number().int(), title: z.string().optional() })).optional(),
});

const MessagesValue = z.object({
  messaging_product: z.literal("whatsapp").optional(),
  metadata: z.object({
    display_phone_number: z.string().optional(),
    phone_number_id: z.string().min(1),
  }),
  contacts: z
    .array(z.object({ wa_id: z.string().min(1), profile: z.object({ name: z.string() }).optional() }))
    .optional(),
  messages: z.array(MetaMessage).optional(),
  statuses: z.array(MetaStatus).optional(),
});

const Envelope = z.object({
  object: z.literal("whatsapp_business_account"),
  entry: z.array(
    z.object({
      id: z.string().optional(),
      changes: z.array(z.object({ field: z.string(), value: z.unknown() })),
    }),
  ),
});

const PROVIDER_STATUSES = new Set<ProviderReceiptStatus>(["sent", "delivered", "read", "failed"]);

export type ParseWebhookResult =
  | { ok: true; events: InboundEventV1[]; statuses: StatusUpdate[]; ignored: IgnoredItem[] }
  | { ok: false; errors: z.ZodIssue[] };

/**
 * Convierte un webhook de Meta a eventos de entrada y actualizaciones de estado.
 * - Un cuerpo que no es `whatsapp_business_account` se ignora (ok, con motivo), no se descarta en silencio.
 * - Dentro de un envelope válido, los mensajes de tipo no soportado se conservan como `unsupported`.
 * - Los valores de otros números de la misma aplicación se ignoran por phone_number_id.
 */
export function parseWebhook(payload: unknown, cfg: CloudApiConfig): ParseWebhookResult {
  const obj = payload as { object?: unknown } | null;
  if (!obj || typeof obj !== "object" || obj.object !== "whatsapp_business_account") {
    return {
      ok: true,
      events: [],
      statuses: [],
      ignored: [{ reason: "object-no-whatsapp" }],
    };
  }

  const env = Envelope.safeParse(payload);
  if (!env.success) return { ok: false, errors: env.error.issues };

  const events: InboundEventV1[] = [];
  const statuses: StatusUpdate[] = [];
  const ignored: IgnoredItem[] = [];
  const errors: z.ZodIssue[] = [];

  for (const entry of env.data.entry) {
    for (const change of entry.changes) {
      if (change.field !== "messages") {
        ignored.push({ reason: `field:${change.field}` });
        continue;
      }
      const value = MessagesValue.safeParse(change.value);
      if (!value.success) {
        errors.push(...value.error.issues);
        continue;
      }
      const v = value.data;
      if (v.metadata.phone_number_id !== cfg.phoneNumberId) {
        ignored.push({ reason: "other-phone-number" });
        continue;
      }
      const names = new Map((v.contacts ?? []).map((c) => [c.wa_id, c.profile?.name ?? null]));

      for (const m of v.messages ?? []) {
        events.push(toInbound(m, names.get(m.from) ?? null, cfg));
      }
      for (const s of v.statuses ?? []) {
        if (!PROVIDER_STATUSES.has(s.status as ProviderReceiptStatus)) {
          ignored.push({ reason: `status:${s.status}` });
          continue;
        }
        const update: StatusUpdate = {
          providerMessageId: s.id,
          status: s.status as ProviderReceiptStatus,
          occurredAt: unixToIso(s.timestamp),
          recipientWaId: s.recipient_id,
        };
        const code = s.errors?.[0]?.code;
        if (code !== undefined) update.errorCode = String(code);
        statuses.push(update);
      }
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, events, statuses, ignored };
}

function unixToIso(seconds: string): string {
  return new Date(Number(seconds) * 1000).toISOString();
}

function toInbound(
  m: z.infer<typeof MetaMessage>,
  contactName: string | null,
  cfg: CloudApiConfig,
): InboundEventV1 {
  return {
    schemaVersion: 1,
    organizationId: cfg.organizationId,
    channelId: cfg.channelId,
    provider: "cloud-api",
    providerEventId: m.id,
    providerMessageId: m.id,
    externalContactId: m.from,
    contactDisplayName: contactName,
    occurredAt: unixToIso(m.timestamp),
    direction: "inbound",
    content: toContent(m),
    raw: m,
  };
}

function toContent(m: z.infer<typeof MetaMessage>): InboundEventV1["content"] {
  switch (m.type) {
    case "text":
      return { type: "text", text: m.text!.body };
    case "image":
      return mediaContent("image", m.image);
    case "audio":
      return mediaContent("audio", m.audio);
    case "video":
      return mediaContent("video", m.video);
    case "document":
      return mediaContent("document", m.document);
    case "location":
      return {
        type: "location",
        lat: m.location!.latitude,
        lng: m.location!.longitude,
        label: m.location!.name ?? m.location!.address ?? null,
      };
    case "interactive": {
      const reply = m.interactive?.button_reply ?? m.interactive?.list_reply;
      if (reply) return { type: "interactive", replyId: reply.id, title: reply.title };
      return { type: "unsupported", rawType: "interactive" };
    }
    case "button":
      // Respuesta a un botón de plantilla (quick reply).
      if (m.button) return { type: "interactive", replyId: m.button.payload, title: m.button.text };
      return { type: "unsupported", rawType: "button" };
    default:
      return { type: "unsupported", rawType: m.type };
  }
}

function mediaContent(
  kind: "image" | "audio" | "video" | "document",
  media: z.infer<typeof MediaPayload> | undefined,
): InboundEventV1["content"] {
  if (!media) return { type: "unsupported", rawType: kind };
  return {
    type: "media",
    kind,
    mediaRef: media.mime_type ? { mimeType: media.mime_type } : {},
    caption: media.caption ?? null,
  };
}
