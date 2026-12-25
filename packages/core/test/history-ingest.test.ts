import { describe, expect, it } from "vitest";
import type { HistoryEventV2 } from "@agency/contracts";
import {
  HISTORY_OUTBOUND_AUTHOR_TYPE,
  ingestHistoryEvent,
  ingestInbound,
  type JobPort,
  type UseCaseResult,
} from "../src";
import { channelIdentityId } from "../src/identity";
import {
  CHANNEL,
  FixedClock,
  ORG,
  OTHER_ORG,
  SequentialIds,
  T0,
  emptyPorts,
  inboundEvent,
  newConversation,
} from "./fakes";

const JID = "34600000001";
const HOUR = 3_600_000;

function historyEvent(over: Partial<HistoryEventV2> = {}): HistoryEventV2 {
  return {
    schemaVersion: 2,
    organizationId: ORG,
    channelId: CHANNEL,
    provider: "baileys-gateway",
    providerMessageId: "HIST-0001",
    chatJid: JID,
    chatKind: "individual",
    chatDisplayName: "Lucía Martínez",
    direction: "inbound",
    senderJid: null,
    senderDisplayName: null,
    occurredAt: new Date(T0.getTime() - 3 * HOUR).toISOString(),
    quotedProviderMessageId: null,
    editedAt: null,
    deletedAt: null,
    content: { type: "text", text: "Hola, ¿cuánto cuesta una mesa?" },
    origin: "history",
    ...over,
  };
}

/** `conv = null` arranca sin conversación previa (chat nuevo). */
function setup(conv: ReturnType<typeof newConversation> | null = newConversation({ identityId: channelIdentityId(ORG, JID) })) {
  const ports = emptyPorts();
  if (conv) void ports.conversations.save(conv);
  const jobs: Array<{ id: string; name: string }> = [];
  const jobPort: JobPort = {
    async emit(event) {
      jobs.push({ id: event.id, name: event.name });
    },
  };
  const deps = { ...ports, clock: new FixedClock(T0), ids: new SequentialIds(), jobs: jobPort };
  return { ports, deps, jobs, conv: conv ?? newConversation() };
}

function ingest(deps: ReturnType<typeof setup>["deps"], event: unknown, signatureVerified = true) {
  return ingestHistoryEvent({ event, organizationId: ORG, channelId: CHANNEL, signatureVerified }, deps);
}

function unwrap<T>(res: UseCaseResult<T>): T {
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  return res.value;
}

describe("ingestHistoryEvent: idempotencia", () => {
  it("crea contacto, conversación y mensaje la primera vez", async () => {
    const { ports, deps } = setup(null);
    const out = unwrap(await ingest(deps, historyEvent()));

    expect(out.isDuplicate).toBe(false);
    expect(out.patched).toBe(false);
    expect(ports.messages.items.size).toBe(1);
    const conv = await ports.conversations.findById(out.conversationId, ORG);
    expect(conv?.identityId).toBe(channelIdentityId(ORG, JID));
    expect(conv?.chatKind).toBe("individual");
    expect(ports.contacts.items.size).toBe(1);
  });

  it("reimportar el mismo mensaje no duplica y devuelve isDuplicate", async () => {
    const { ports, deps } = setup();
    unwrap(await ingest(deps, historyEvent()));
    const again = unwrap(await ingest(deps, historyEvent()));

    expect(again.isDuplicate).toBe(true);
    expect(again.patched).toBe(false);
    expect(ports.messages.items.size).toBe(1);
  });

  it("un mensaje que ya llegó en vivo se conserva una sola vez", async () => {
    const { ports, deps } = setup();
    // Mismo id de WhatsApp por ambos caminos: el gateway usa el id del mensaje como providerEventId.
    unwrap(
      await ingestInbound(
        {
          event: inboundEvent({ providerEventId: "HIST-0001", providerMessageId: "HIST-0001", externalContactId: JID }),
          organizationId: ORG,
          channelId: CHANNEL,
          signatureVerified: true,
        },
        deps,
      ),
    );
    const out = unwrap(await ingest(deps, historyEvent({ providerMessageId: "HIST-0001" })));

    expect(out.isDuplicate).toBe(true);
    expect(ports.messages.items.size).toBe(1);
  });

  it("un evento con firma no verificada o de otra organización se rechaza", async () => {
    const { deps } = setup();
    const unsigned = await ingest(deps, historyEvent(), false);
    expect(unsigned.ok).toBe(false);
    if (!unsigned.ok) expect(unsigned.error.code).toBe("SIGNATURE_INVALID");

    const wrongOrg = await ingestHistoryEvent(
      { event: historyEvent({ organizationId: OTHER_ORG }), organizationId: ORG, channelId: CHANNEL, signatureVerified: true },
      deps,
    );
    expect(wrongOrg.ok).toBe(false);
    if (!wrongOrg.ok) expect(wrongOrg.error.code).toBe("SCOPE_MISMATCH");
  });

  it("valida el esquema: una versión distinta de 2 se rechaza sin escribir", async () => {
    const { ports, deps } = setup();
    const res = await ingest(deps, { ...historyEvent(), schemaVersion: 1 });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("INVALID_INPUT");
    expect(ports.messages.items.size).toBe(0);
  });
});

describe("ingestHistoryEvent: salientes y grupos", () => {
  it("un saliente se guarda como enviado, sin cola de envío ni outbox", async () => {
    const { ports, deps, jobs } = setup();
    const out = unwrap(
      await ingest(deps, historyEvent({ direction: "outbound", providerMessageId: "OUT-1" })),
    );

    const msg = await ports.messages.findById(out.messageId, ORG);
    expect(msg?.direction).toBe("outbound");
    expect(msg?.status).toBe("sent");
    expect(msg?.authorType).toBe(HISTORY_OUTBOUND_AUTHOR_TYPE);
    expect(msg?.sentAt).not.toBeNull();
    expect(ports.outbox.items.size).toBe(0);
    expect(jobs).toHaveLength(0);
  });

  it("un grupo se identifica por su chatJid con chatKind group y guarda el remitente", async () => {
    const { ports, deps } = setup(null);
    const groupJid = "120363000000000000@g.us";
    const out = unwrap(
      await ingest(
        deps,
        historyEvent({
          chatJid: groupJid,
          chatKind: "group",
          chatDisplayName: "Equipo obra",
          senderJid: "34600000002@s.whatsapp.net",
          senderDisplayName: "Pedro",
        }),
      ),
    );

    const conv = await ports.conversations.findById(out.conversationId, ORG);
    expect(conv?.chatKind).toBe("group");
    expect(conv?.identityId).toBe(channelIdentityId(ORG, groupJid));
    const contact = await ports.contacts.findById(conv!.contactId!, ORG);
    expect(contact?.displayName).toBe("Equipo obra");
    // "group" no existe en el enum contact_segment de la base: el grupo se segmenta como "other".
    expect(contact?.segment).toBe("other");
    const msg = await ports.messages.findById(out.messageId, ORG);
    expect(msg?.senderDisplayName).toBe("Pedro");
  });

  it("reutiliza la conversación en vivo del mismo chat (misma identidad)", async () => {
    const { ports, deps, conv } = setup();
    const out = unwrap(await ingest(deps, historyEvent()));
    expect(out.conversationId).toBe(conv.id);
    expect(ports.conversations.items.size).toBe(1);
  });
});

describe("ingestHistoryEvent: sin efectos colaterales", () => {
  it("no dispara IA, no suma no leídos ni mueve la última entrada, ni con la IA activa", async () => {
    const before = newConversation({
      automode: "AI_ON",
      unreadCount: 3,
      lastInboundAt: new Date(T0.getTime() - 5 * HOUR),
      lastMessageAt: new Date(T0.getTime() - 5 * HOUR),
      identityId: channelIdentityId(ORG, JID),
    });
    const { ports, deps, jobs } = setup(before);

    unwrap(await ingest(deps, historyEvent()));
    unwrap(await ingest(deps, historyEvent({ direction: "outbound", providerMessageId: "OUT-2" })));

    const after = await ports.conversations.findById(before.id, ORG);
    expect(after?.unreadCount).toBe(3);
    expect(after?.lastInboundAt).toEqual(before.lastInboundAt);
    // R2 (D111): la hora del último mensaje avanza con cada mensaje contable del historial (occurredAt, T0 - 3 h).
    // Lo que no cambia es la bandeja: no leídos, última entrada y automode.
    expect(after?.lastMessageAt).toEqual(new Date(T0.getTime() - 3 * HOUR));
    expect(after?.automode).toBe("AI_ON");
    expect(jobs.filter((j) => j.name === "ai.run.requested")).toHaveLength(0);
  });
});

describe("ingestHistoryEvent: ediciones y eliminaciones", () => {
  it("una edición posterior actualiza el mensaje existente en vez de crear otro", async () => {
    const { ports, deps } = setup();
    const first = unwrap(await ingest(deps, historyEvent()));
    const editedAt = new Date(T0.getTime() - HOUR).toISOString();
    const edit = unwrap(
      await ingest(deps, historyEvent({ editedAt, content: { type: "text", text: "Hola, ¿precio de la mesa?" } })),
    );

    expect(edit.messageId).toBe(first.messageId);
    expect(edit.isDuplicate).toBe(true);
    expect(edit.patched).toBe(true);
    expect(ports.messages.items.size).toBe(1);
    const msg = await ports.messages.findById(first.messageId, ORG);
    expect(msg?.body).toBe("Hola, ¿precio de la mesa?");
    expect(msg?.editedAt).toEqual(new Date(editedAt));
  });

  it("una copia de una edición antigua no reemplaza la más reciente", async () => {
    const { ports, deps } = setup();
    const newer = new Date(T0.getTime() - HOUR).toISOString();
    const older = new Date(T0.getTime() - 2 * HOUR).toISOString();
    unwrap(await ingest(deps, historyEvent({ editedAt: newer, content: { type: "text", text: "versión nueva" } })));
    const stale = unwrap(await ingest(deps, historyEvent({ editedAt: older, content: { type: "text", text: "versión vieja" } })));

    expect(stale.patched).toBe(false);
    const msg = await ports.messages.findById(stale.messageId, ORG);
    expect(msg?.body).toBe("versión nueva");
  });

  it("reimportar una edición ya aplicada no produce cambios", async () => {
    const { deps } = setup();
    const editedAt = new Date(T0.getTime() - HOUR).toISOString();
    unwrap(await ingest(deps, historyEvent({ editedAt })));
    const again = unwrap(await ingest(deps, historyEvent({ editedAt })));
    expect(again.patched).toBe(false);
  });

  it("una eliminación marca el mensaje y no se deshace con una copia posterior", async () => {
    const { ports, deps } = setup();
    const first = unwrap(await ingest(deps, historyEvent()));
    const deletedAt = new Date(T0.getTime() - HOUR).toISOString();
    const del = unwrap(await ingest(deps, historyEvent({ deletedAt })));
    expect(del.patched).toBe(true);

    const copyWithoutDelete = unwrap(await ingest(deps, historyEvent()));
    expect(copyWithoutDelete.patched).toBe(false);
    const msg = await ports.messages.findById(first.messageId, ORG);
    expect(msg?.deletedAt).toEqual(new Date(deletedAt));
    expect(ports.messages.items.size).toBe(1);
  });

  it("una eliminación que llega antes que el mensaje crea el mensaje ya marcado", async () => {
    const { ports, deps } = setup();
    const deletedAt = new Date(T0.getTime() - HOUR).toISOString();
    const out = unwrap(await ingest(deps, historyEvent({ deletedAt })));
    expect(out.isDuplicate).toBe(false);
    const msg = await ports.messages.findById(out.messageId, ORG);
    expect(msg?.deletedAt).toEqual(new Date(deletedAt));
  });
});

describe("ingestHistoryEvent: medios", () => {
  const sha = "a".repeat(64);
  const objectKey = `media/${ORG}/${sha}`;

  it("un medio con objectKey guarda la referencia y el tipo de medio", async () => {
    const { ports, deps } = setup();
    const out = unwrap(
      await ingest(
        deps,
        historyEvent({
          providerMessageId: "IMG-1",
          content: {
            type: "media",
            media: {
              kind: "image",
              mimeType: "image/jpeg",
              fileName: null,
              fileSize: 1234,
              sha256: sha,
              objectKey,
              voiceNote: false,
              unavailableReason: null,
              caption: "Plano",
            },
          },
        }),
      ),
    );

    const msg = await ports.messages.findById(out.messageId, ORG);
    expect(msg?.contentType).toBe("image");
    expect(msg?.body).toBe("Plano");
    expect((msg?.content as { media: { objectKey: string } }).media.objectKey).toBe(objectKey);
  });

  it("un medio no disponible guarda el motivo y no falla", async () => {
    const { ports, deps } = setup();
    const res = await ingest(
      deps,
      historyEvent({
        providerMessageId: "AUD-1",
        content: {
          type: "media",
          media: {
            kind: "audio",
            mimeType: "audio/ogg",
            fileName: null,
            fileSize: null,
            sha256: null,
            objectKey: null,
            voiceNote: true,
            unavailableReason: "Expirado en WhatsApp y el teléfono ya no lo tiene",
            caption: null,
          },
        },
      }),
    );
    expect(res.ok).toBe(true);
    const out = unwrap(res);
    const msg = await ports.messages.findById(out.messageId, ORG);
    expect(msg?.contentType).toBe("audio");
    const media = (msg?.content as { media: { unavailableReason: string | null; objectKey: string | null } }).media;
    expect(media.unavailableReason).toBe("Expirado en WhatsApp y el teléfono ya no lo tiene");
    expect(media.objectKey).toBeNull();
  });

  it("un medio sin objectKey de otra organización se rechaza", async () => {
    const { deps } = setup();
    const res = await ingest(
      deps,
      historyEvent({
        providerMessageId: "DOC-1",
        content: {
          type: "media",
          media: {
            kind: "document",
            mimeType: "application/pdf",
            fileName: "x.pdf",
            fileSize: 10,
            sha256: sha,
            objectKey: `media/${OTHER_ORG}/${sha}`,
            voiceNote: false,
            unavailableReason: null,
            caption: null,
          },
        },
      }),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("SCOPE_MISMATCH");
  });

  it("un sticker se guarda como imagen", async () => {
    const { ports, deps } = setup();
    const out = unwrap(
      await ingest(
        deps,
        historyEvent({
          providerMessageId: "STK-1",
          content: {
            type: "media",
            media: {
              kind: "sticker",
              mimeType: "image/webp",
              fileName: null,
              fileSize: null,
              sha256: null,
              objectKey: null,
              voiceNote: false,
              unavailableReason: "Sticker no descargado",
              caption: null,
            },
          },
        }),
      ),
    );
    expect((await ports.messages.findById(out.messageId, ORG))?.contentType).toBe("image");
  });
});

/** Medio tal como lo publica el gateway: primero pendiente (sin objeto ni motivo) y después resuelto con la misma clave. */
function medio(over: Partial<{ objectKey: string | null; unavailableReason: string | null; caption: string | null }>) {
  return {
    type: "media" as const,
    media: {
      kind: "image" as const,
      mimeType: "image/jpeg",
      fileName: null,
      fileSize: 1234,
      sha256: "c".repeat(64),
      objectKey: null,
      voiceNote: false,
      unavailableReason: null,
      caption: null,
      ...over,
    },
  };
}

describe("ingestHistoryEvent: un medio pendiente se completa con su versión resuelta", () => {
  const objectKey = `media/${ORG}/${"c".repeat(64)}`;

  it("el duplicado con el objeto ya guardado completa el medio del mensaje pendiente", async () => {
    const { ports, deps } = setup();
    const pendiente = unwrap(
      await ingest(deps, historyEvent({ providerMessageId: "IMG-P1", content: medio({ caption: "Plano" }) })),
    );
    const resuelto = unwrap(
      await ingest(deps, historyEvent({ providerMessageId: "IMG-P1", content: medio({ objectKey, caption: "Plano" }) })),
    );

    expect(resuelto).toMatchObject({ messageId: pendiente.messageId, isDuplicate: true, patched: true });
    const msg = await ports.messages.findById(pendiente.messageId, ORG);
    expect((msg?.content as { media: { objectKey: string | null } }).media.objectKey).toBe(objectKey);
    expect(msg?.contentType).toBe("image");
    expect(msg?.body).toBe("Plano");
  });

  it("el duplicado con el motivo de no disponible también completa el medio pendiente", async () => {
    const { ports, deps } = setup();
    const pendiente = unwrap(await ingest(deps, historyEvent({ providerMessageId: "IMG-P2", content: medio({}) })));
    const sinMedio = "Telefono sin el medio";
    const res = unwrap(
      await ingest(deps, historyEvent({ providerMessageId: "IMG-P2", content: medio({ unavailableReason: sinMedio }) })),
    );

    expect(res).toMatchObject({ messageId: pendiente.messageId, patched: true });
    const media = (await ports.messages.findById(pendiente.messageId, ORG))?.content as {
      media: { unavailableReason: string | null };
    };
    expect(media.media.unavailableReason).toBe(sinMedio);
  });

  it("un duplicado pendiente no deshace un medio ya resuelto", async () => {
    const { ports, deps } = setup();
    const resuelto = unwrap(
      await ingest(deps, historyEvent({ providerMessageId: "IMG-P3", content: medio({ objectKey }) })),
    );
    const repetido = unwrap(await ingest(deps, historyEvent({ providerMessageId: "IMG-P3", content: medio({}) })));

    expect(repetido).toMatchObject({ messageId: resuelto.messageId, isDuplicate: true, patched: false });
    const media = (await ports.messages.findById(resuelto.messageId, ORG))?.content as { media: { objectKey: string | null } };
    expect(media.media.objectKey).toBe(objectKey);
  });
});

describe("ingestHistoryEvent: un motivo genérico se sustituye por uno más preciso", () => {
  const objectKey = `media/${ORG}/${"c".repeat(64)}`;

  it("un duplicado con sin_url_en_historial sustituye al motivo genérico error_descarga", async () => {
    const { ports, deps } = setup();
    const pendiente = unwrap(await ingest(deps, historyEvent({ providerMessageId: "VO-1", content: medio({}) })));
    unwrap(await ingest(deps, historyEvent({ providerMessageId: "VO-1", content: medio({ unavailableReason: "error_descarga" }) })));

    const res = unwrap(
      await ingest(deps, historyEvent({ providerMessageId: "VO-1", content: medio({ unavailableReason: "sin_url_en_historial" }) })),
    );

    expect(res).toMatchObject({ messageId: pendiente.messageId, isDuplicate: true, patched: true });
    const media = (await ports.messages.findById(pendiente.messageId, ORG))?.content as { media: { unavailableReason: string | null } };
    expect(media.media.unavailableReason).toBe("sin_url_en_historial");
  });

  it("un duplicado con el objeto resuelto sustituye al motivo genérico error_descarga", async () => {
    const { ports, deps } = setup();
    const guardado = unwrap(
      await ingest(deps, historyEvent({ providerMessageId: "VO-2", content: medio({ unavailableReason: "error_descarga" }) })),
    );

    const res = unwrap(await ingest(deps, historyEvent({ providerMessageId: "VO-2", content: medio({ objectKey }) })));

    expect(res).toMatchObject({ messageId: guardado.messageId, patched: true });
    const media = (await ports.messages.findById(guardado.messageId, ORG))?.content as { media: { objectKey: string | null } };
    expect(media.media.objectKey).toBe(objectKey);
  });

  it("no_disponible, el motivo genérico de respaldo del gateway, también se sustituye", async () => {
    const { ports, deps } = setup();
    const guardado = unwrap(
      await ingest(deps, historyEvent({ providerMessageId: "VO-3", content: medio({ unavailableReason: "no_disponible" }) })),
    );

    const res = unwrap(
      await ingest(deps, historyEvent({ providerMessageId: "VO-3", content: medio({ unavailableReason: "telefono_sin_medio" }) })),
    );

    expect(res).toMatchObject({ messageId: guardado.messageId, patched: true });
    const media = (await ports.messages.findById(guardado.messageId, ORG))?.content as { media: { unavailableReason: string | null } };
    expect(media.media.unavailableReason).toBe("telefono_sin_medio");
  });

  it("control: un motivo preciso guardado no se sustituye por el genérico error_descarga", async () => {
    const { ports, deps } = setup();
    const guardado = unwrap(
      await ingest(deps, historyEvent({ providerMessageId: "VO-4", content: medio({ unavailableReason: "sin_url_en_historial" }) })),
    );

    const repetido = unwrap(
      await ingest(deps, historyEvent({ providerMessageId: "VO-4", content: medio({ unavailableReason: "error_descarga" }) })),
    );

    expect(repetido).toMatchObject({ messageId: guardado.messageId, patched: false });
    const media = (await ports.messages.findById(guardado.messageId, ORG))?.content as { media: { unavailableReason: string | null } };
    expect(media.media.unavailableReason).toBe("sin_url_en_historial");
  });
});

describe("ingestHistoryEvent: un medio guardado en vivo no tiene medio de historial", () => {
  const objectKey = `media/${ORG}/${"c".repeat(64)}`;

  it("la copia del historial de un medio recibido en vivo no falla, no lo sustituye y no cuenta como cambio", async () => {
    const { ports, deps } = setup();
    // Mismo id de WhatsApp: primero llega en vivo (contenido { type, kind, mediaRef, caption }, sin `media`).
    unwrap(
      await ingestInbound(
        {
          event: inboundEvent({
            providerEventId: "IMG-V1",
            providerMessageId: "IMG-V1",
            externalContactId: JID,
            content: { type: "media", kind: "image", mediaRef: { url: "https://mmg.test/IMG-V1.jpg", mimeType: "image/jpeg" }, caption: null },
          }),
          organizationId: ORG,
          channelId: CHANNEL,
          signatureVerified: true,
        },
        deps,
      ),
    );

    const repetido = unwrap(
      await ingest(deps, historyEvent({ providerMessageId: "IMG-V1", content: medio({ objectKey }) })),
    );

    expect(repetido).toMatchObject({ isDuplicate: true, patched: false });
    const guardado = [...ports.messages.items.values()].find((m) => m.providerMessageId === "IMG-V1");
    expect(guardado?.contentType).toBe("image");
    expect(guardado?.content).toMatchObject({ type: "media", kind: "image" });
    expect(ports.messages.items.size).toBe(1);
  });
});
