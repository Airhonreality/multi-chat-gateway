import { and, eq } from "drizzle-orm";
import { HistoryProgress, type HistoryControlCommand } from "@agency/contracts";
import type { HistoryImportPort } from "@agency/core";
import { type Db, withTenant } from "./connection";
import * as schema from "./schema";

/**
 * Estado de importación de historial por canal (tabla `history_import_progress`, migración 0009).
 * Implementa `HistoryImportPort` de core y añade lo que necesita la ruta de progreso del gateway:
 * guardar el reporte y entregar la orden pendiente (pausa/reanudación/reintento) una sola vez.
 */
export class DrizzleHistoryImportState implements HistoryImportPort {
  constructor(private readonly db: Db) {}

  async readProgress(organizationId: string, channelId: string): Promise<HistoryProgress | null> {
    return withTenant(this.db, organizationId, async (tx) => {
      const [row] = await tx
        .select({ progress: schema.historyImportProgress.progress })
        .from(schema.historyImportProgress)
        .where(
          and(
            eq(schema.historyImportProgress.organizationId, organizationId),
            eq(schema.historyImportProgress.channelId, channelId),
          ),
        )
        .limit(1);
      if (!row) return null;
      const parsed = HistoryProgress.safeParse(row.progress);
      return parsed.success ? parsed.data : null;
    });
  }

  async enqueueControl(
    organizationId: string,
    channelId: string,
    command: HistoryControlCommand,
    requestedAt: Date,
  ): Promise<void> {
    await withTenant(this.db, organizationId, async (tx) => {
      await tx
        .insert(schema.historyImportProgress)
        .values({ organizationId, channelId, pendingControl: command.action, updatedAt: requestedAt })
        .onConflictDoUpdate({
          target: [schema.historyImportProgress.organizationId, schema.historyImportProgress.channelId],
          set: { pendingControl: command.action, updatedAt: requestedAt },
        });
    });
  }

  /**
   * Guarda el progreso que reporta el gateway y devuelve la orden pendiente, borrándola en la misma
   * sentencia: una orden se entrega una sola vez aunque el gateway reintente el reporte.
   */
  async saveProgress(
    organizationId: string,
    channelId: string,
    progress: HistoryProgress,
    now: Date,
  ): Promise<{ pendingControl: HistoryControlCommand["action"] | null }> {
    return withTenant(this.db, organizationId, async (tx) => {
      await tx
        .insert(schema.historyImportProgress)
        .values({ organizationId, channelId, progress, updatedAt: now })
        .onConflictDoUpdate({
          target: [schema.historyImportProgress.organizationId, schema.historyImportProgress.channelId],
          set: { progress, updatedAt: now },
        });
      // Se lee antes de borrarla: un UPDATE ... RETURNING devuelve el valor ya borrado (null) y la orden se perdía.
      const [current] = await tx
        .select({ pendingControl: schema.historyImportProgress.pendingControl })
        .from(schema.historyImportProgress)
        .where(
          and(
            eq(schema.historyImportProgress.organizationId, organizationId),
            eq(schema.historyImportProgress.channelId, channelId),
          ),
        );
      const action = current?.pendingControl ?? null;
      if (action !== null) {
        await tx
          .update(schema.historyImportProgress)
          .set({ pendingControl: null })
          .where(
            and(
              eq(schema.historyImportProgress.organizationId, organizationId),
              eq(schema.historyImportProgress.channelId, channelId),
            ),
          );
      }
      return { pendingControl: action as HistoryControlCommand["action"] | null };
    });
  }

  /** Progreso de todos los canales de la organización (para la UI cuando no se filtra por canal). */
  async listProgress(organizationId: string): Promise<HistoryProgress[]> {
    return withTenant(this.db, organizationId, async (tx) => {
      const rows = await tx
        .select({ progress: schema.historyImportProgress.progress })
        .from(schema.historyImportProgress)
        .where(eq(schema.historyImportProgress.organizationId, organizationId));
      return rows.flatMap((r) => {
        const parsed = HistoryProgress.safeParse(r.progress);
        return parsed.success ? [parsed.data] : [];
      });
    });
  }
}

export function createHistoryImportState(db: Db): DrizzleHistoryImportState {
  return new DrizzleHistoryImportState(db);
}
