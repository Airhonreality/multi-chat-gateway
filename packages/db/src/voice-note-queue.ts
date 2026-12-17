import { and, asc, eq, isNull, or, sql } from "drizzle-orm";
import { VoiceNoteTranscription, type VoiceNoteTranscription as VoiceNoteState } from "@agency/contracts";
import type { VoiceNoteCandidate, VoiceNoteQueue } from "@agency/core";
import type { Db } from "./connection";
import * as schema from "./schema";

/**
 * Cola de notas de voz (VoiceNoteQueue del núcleo) sobre `messages.content`. El estado vive en
 * `content.media.transcription`, así que no hay tabla ni migración. El trabajador es del sistema
 * (cruza organizaciones, igual que el relay del outbox), por eso usa la conexión sin contexto de
 * tenant; cada escritura va acotada por id y organización.
 */
export class DrizzleVoiceNoteQueue implements VoiceNoteQueue {
  constructor(private readonly db: Db) {}

  async findDue(now: Date, limit: number): Promise<VoiceNoteCandidate[]> {
    const content = schema.messages.content;
    const state = sql`${content} -> 'media' -> 'transcription'`;
    const rows = await this.db
      .select({
        id: schema.messages.id,
        organizationId: schema.messages.organizationId,
        content: content,
      })
      .from(schema.messages)
      .where(
        and(
          sql`${content} ->> 'type' = 'media'`,
          sql`${content} -> 'media' ->> 'voiceNote' = 'true'`,
          sql`${content} -> 'media' ->> 'objectKey' is not null`,
          isNull(schema.messages.deletedAt),
          or(
            sql`${state} is null`,
            and(
              sql`${state} ->> 'status' = 'pendiente'`,
              or(
                sql`${state} ->> 'nextAttemptAt' is null`,
                // Fecha como texto ISO: postgres.js no serializa un Date como parámetro suelto.
                sql`(${state} ->> 'nextAttemptAt')::timestamptz <= ${now.toISOString()}::timestamptz`,
              ),
            ),
          ),
        ),
      )
      .orderBy(asc(schema.messages.createdAt))
      .limit(limit);

    const out: VoiceNoteCandidate[] = [];
    for (const row of rows) {
      const media = (row.content as { media?: { objectKey?: unknown; mimeType?: unknown; transcription?: unknown } }).media;
      if (typeof media?.objectKey !== "string") continue;
      const parsed = VoiceNoteTranscription.safeParse(media.transcription ?? null);
      out.push({
        organizationId: row.organizationId,
        messageId: row.id,
        objectKey: media.objectKey,
        mimeType: typeof media.mimeType === "string" ? media.mimeType : "application/octet-stream",
        transcription: parsed.success ? parsed.data : null,
      });
    }
    return out;
  }

  async saveTranscription(organizationId: string, messageId: string, transcription: VoiceNoteState): Promise<void> {
    await this.db
      .update(schema.messages)
      .set({
        // ::text::jsonb: postgres.js trata un string con tipo jsonb como valor JSON y lo guarda doble codificado.
        content: sql`jsonb_set(${schema.messages.content}, '{media,transcription}', ${JSON.stringify(transcription)}::text::jsonb, true)`,
      })
      .where(and(eq(schema.messages.id, messageId), eq(schema.messages.organizationId, organizationId)));
  }
}
