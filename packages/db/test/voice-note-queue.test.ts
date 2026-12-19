import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { failedState, transcribedState } from "@agency/core";
import { openMigrated, createConversation } from "./helpers";
import { DrizzleVoiceNoteQueue } from "../src/voice-note-queue";
import * as schema from "../src/schema";

const T0 = new Date("2026-12-15T14:00:00.000Z");
const KEY = `media/${"1".repeat(8)}-1111-4111-8111-111111111111/${"a".repeat(64)}`;

function voiceContent(extra: Record<string, unknown> = {}, objectKey: string | null = KEY) {
  return {
    type: "media",
    media: { kind: "audio", mimeType: "audio/ogg; codecs=opus", fileName: null, fileSize: 900, sha256: null, objectKey, voiceNote: true, unavailableReason: null, caption: null, ...extra },
  };
}

describe("cola de notas de voz sobre PGlite", () => {
  it("toma notas de historial y de tiempo real con audio, salta las sin audio, transcritas o futuras, y guarda el estado", async () => {
    const client = await openMigrated();
    try {
      const db = client.db;
      const f = await createConversation(client);
      const orgKey = (org: string) => `media/${org}/${"a".repeat(64)}`;
      const insert = (seq: number, origin: "history" | "realtime", content: unknown, createdAt: Date) =>
        db
          .insert(schema.messages)
          .values({
            organizationId: f.orgId,
            conversationId: f.conversationId,
            channelId: f.channelId,
            seq,
            direction: "inbound",
            authorType: "contact",
            contentType: "audio",
            content: content as Record<string, unknown>,
            status: "received",
            providerMessageId: `WA-${seq}-${randomUUID()}`,
            clientRef: `ref-${seq}-${randomUUID()}`,
            origin,
            createdAt,
          })
          .returning({ id: schema.messages.id });

      const [hist] = await insert(1, "history", voiceContent({}, orgKey(f.orgId)), new Date("2026-12-15T13:00:00Z"));
      const [live] = await insert(2, "realtime", voiceContent({}, orgKey(f.orgId)), new Date("2026-12-15T13:10:00Z"));
      await insert(3, "realtime", voiceContent({}, null), new Date("2026-12-15T13:20:00Z")); // sin audio: no
      await insert(4, "history", voiceContent({ transcription: transcribedState(null, "hecha", "m", T0) }, orgKey(f.orgId)), new Date("2026-12-15T13:30:00Z")); // ya transcrita: no
      const [reintento] = await insert(5, "history", voiceContent({ transcription: failedState(null, "x", null, T0) }, orgKey(f.orgId)), new Date("2026-12-15T13:40:00Z")); // reintento a T0+1min
      await insert(6, "history", { type: "text", text: "hola" }, new Date("2026-12-15T13:50:00Z")); // no es nota

      const queue = new DrizzleVoiceNoteQueue(db);
      const antes = await queue.findDue(T0, 10);
      expect(antes.map((c) => c.messageId)).toEqual([hist!.id, live!.id]); // reintento aún no vencido
      expect(antes[0]!.objectKey).toBe(orgKey(f.orgId));
      expect(antes[0]!.transcription).toBeNull();

      const despues = await queue.findDue(new Date(T0.getTime() + 60_000), 10);
      expect(despues.map((c) => c.messageId)).toEqual([hist!.id, live!.id, reintento!.id]);

      await queue.saveTranscription(f.orgId, hist!.id, transcribedState(null, "quiero dos cajas", "whisperx:small", T0));
      const [row] = await db.select().from(schema.messages).where(eq(schema.messages.id, hist!.id));
      const media = (row!.content as { media: Record<string, unknown> }).media;
      expect(media.objectKey).toBe(orgKey(f.orgId)); // el resto del contenido no se toca
      expect(media.voiceNote).toBe(true);
      expect(media.transcription).toMatchObject({ status: "transcrita", text: "quiero dos cajas" });

      const trasGuardar = await queue.findDue(new Date(T0.getTime() + 60_000), 10);
      expect(trasGuardar.map((c) => c.messageId)).not.toContain(hist!.id);
    } finally {
      await client.close();
    }
  });

  it("no escribe en un mensaje de otra organización", async () => {
    const client = await openMigrated();
    try {
      const f = await createConversation(client);
      const g = await createConversation(client);
      const [msg] = await client.db
        .insert(schema.messages)
        .values({
          organizationId: f.orgId,
          conversationId: f.conversationId,
          channelId: f.channelId,
          seq: 1,
          direction: "inbound",
          authorType: "contact",
          contentType: "audio",
          content: voiceContent(),
          status: "received",
          providerMessageId: "WA-X",
          clientRef: "ref-x",
        })
        .returning({ id: schema.messages.id });
      await new DrizzleVoiceNoteQueue(client.db).saveTranscription(g.orgId, msg!.id, failedState(null, "x", null, T0));
      const [row] = await client.db.select().from(schema.messages).where(eq(schema.messages.id, msg!.id));
      expect((row!.content as { media: Record<string, unknown> }).media.transcription).toBeUndefined();
    } finally {
      await client.close();
    }
  });
});
