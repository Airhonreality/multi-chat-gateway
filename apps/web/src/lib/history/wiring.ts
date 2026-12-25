import { createHash } from "node:crypto";
import {
  abortMediaUpload,
  applyHistoryControl,
  cerrarLoteHistorial,
  completeMediaUpload,
  getHistoryProgress,
  ingestHistoryEvent,
  planMediaUpload,
  reconciliarFijados,
  registrarIdentidadesLid,
  registrarEstadoChat,
  registrarEstadosImportacion,
  type Clock,
} from "@agency/core";
import type { HistoryProgress } from "@agency/contracts";
import type { LiveContainer } from "@agency/db";
import { esEstadoWhatsapp } from "@/lib/estados-whatsapp";
import { logger } from "@/lib/log/logger";
import type { MediaStorageAdapter } from "@agency/media-storage";
import type { HistoryPorts, HistoryIngestResult, HistoryChatStateResult } from "./ports";

/**
 * Cableado de los puertos de historial con los casos de uso de core, la base (LiveContainer) y el
 * almacenamiento de medios (MediaStorageAdapter). Es el único sitio de apps/web que une las tres
 * piezas; las rutas solo ven `HistoryPorts`.
 */
/** Tiempo sin latido a partir del cual la orden de control se considera pendiente (5 min). */
export const GATEWAY_SIN_LATIDO_MS = 5 * 60_000;

export interface HistoryWiringOptions {
  container: LiveContainer;
  storage: MediaStorageAdapter;
  clock?: Clock;
}

/** Progreso vacío para canales que aún no han reportado nada. */
export function emptyHistoryProgress(now: Date): HistoryProgress {
  return {
    state: "pending",
    messagesImported: 0,
    mediaUploaded: 0,
    mediaUnavailable: 0,
    chatsTotal: 0,
    chatsComplete: 0,
    queuePending: 0,
    queueDead: 0,
    updatedAt: now.toISOString(),
  };
}

const STATE_PRECEDENCE: Record<HistoryProgress["state"], number> = {
  failed: 5,
  paused: 4,
  importing: 3,
  partial: 2,
  pending: 1,
  complete: 0,
};

/** Suma de progresos de varios canales. El estado agregado es el más "urgente" de los canales. */
export function aggregateHistoryProgress(items: HistoryProgress[], now: Date): HistoryProgress {
  if (items.length === 0) return emptyHistoryProgress(now);
  const sum = (pick: (p: HistoryProgress) => number) => items.reduce((acc, p) => acc + pick(p), 0);
  const state = items.reduce<HistoryProgress["state"]>(
    (worst, p) => (STATE_PRECEDENCE[p.state] > STATE_PRECEDENCE[worst] ? p.state : worst),
    "complete",
  );
  const latest = items.reduce((max, p) => (p.updatedAt > max ? p.updatedAt : max), items[0]!.updatedAt);
  return {
    state,
    messagesImported: sum((p) => p.messagesImported),
    mediaUploaded: sum((p) => p.mediaUploaded),
    mediaUnavailable: sum((p) => p.mediaUnavailable),
    chatsTotal: sum((p) => p.chatsTotal),
    chatsComplete: sum((p) => p.chatsComplete),
    queuePending: sum((p) => p.queuePending),
    queueDead: sum((p) => p.queueDead),
    updatedAt: latest,
  };
}

/**
 * Huella del cableado: hash del código fuente de `createHistoryPorts`. Se guarda junto a los puertos al
 * adjuntarlos al contenedor. Si el proceso conserva un contenedor cacheado (globalThis, runtime.ts) creado
 * con otro código, la huella no coincide y runtime.ts recablea los puertos. Cambia sola con cualquier edición
 * de la fábrica: no hay que acordarse de subir un número de versión.
 */
export const HISTORY_WIRING_ID: string = createHash("sha256").update(createHistoryPorts.toString()).digest("hex").slice(0, 16);

export function createHistoryPorts({ container, storage, clock }: HistoryWiringOptions): HistoryPorts {
  const now = (): Date => (clock ?? container.clock).now();
  const deps = { media: storage, mediaObjects: container.mediaObjects };
  const importState = container.historyImport;

  return {
    async planMediaUpload({ organizationId, request }) {
      const result = await planMediaUpload({ organizationId, request }, deps);
      if (!result.ok) throw new Error(`planMediaUpload: ${result.error.code}`);
      return result.value;
    },

    async completeMediaUpload({ organizationId, request }) {
      const result = await completeMediaUpload({ organizationId, request }, deps);
      if (!result.ok) throw new Error(`completeMediaUpload: ${result.error.code}`);
    },

    async abortMediaUpload({ organizationId, request }) {
      const result = await abortMediaUpload({ organizationId, request }, deps);
      if (!result.ok) throw new Error(`abortMediaUpload: ${result.error.code}`);
    },

    async ingestHistoryEvent({ organizationId, channelId, event }): Promise<HistoryIngestResult> {
      // Un estado (status@broadcast) no es un chat: se acepta sin crear conversación, contacto ni mensaje.
      if (esEstadoWhatsapp(event.chatJid)) return { ok: true, duplicate: false, skipped: "estado" };
      const result = await ingestHistoryEvent(
        // La firma HMAC del gateway ya la verificó la ruta antes de llegar aquí.
        { event, organizationId, channelId, signatureVerified: true },
        {
          conversations: container.conversations,
          messages: container.messages,
          contacts: container.contacts,
          uow: container.uow,
          clock: container.clock,
          ids: container.ids,
        },
      );
      if (!result.ok) return { ok: false, code: result.error.code };
      if (result.value.skipped) return { ok: true, duplicate: false, skipped: result.value.skipped };
      return { ok: true, duplicate: result.value.isDuplicate, conversationId: result.value.conversationId ?? undefined };
    },

    async registrarEstadoChat({ organizationId, channelId, state }): Promise<HistoryChatStateResult> {
      const result = await registrarEstadoChat({ organizationId, channelId, state }, { uow: container.uow });
      if (!result.ok) return { ok: false, code: result.error.code };
      return { ok: true, aplicado: result.value.aplicado };
    },

    async reconciliarFijados({ organizationId, channelId, chatJids }) {
      const result = await reconciliarFijados({ organizationId, channelId, chatJids }, { uow: container.uow });
      if (!result.ok) return { ok: false, code: result.error.code };
      return { ok: true, desfijados: result.value.desfijados };
    },

    async registrarIdentidadesLid({ organizationId, channelId, mapeos }) {
      const result = await registrarIdentidadesLid({ organizationId, channelId, mapeos }, { uow: container.uow, clock: { now } });
      if (!result.ok) return { ok: false, code: result.error.code };
      return { ok: true, aplicados: result.value.aplicados };
    },

    async cerrarLoteHistorial({ organizationId, conversationIds }) {
      if (conversationIds.length === 0) return;
      // Nunca lanza: el lote ya está ingerido y un chat que no se cierra se reintenta en el siguiente lote que lo toque.
      try {
        // El contenedor es el UowPorts que usa reorderConversationHistory (etapa g, D97).
        const result = await cerrarLoteHistorial({ organizationId, conversationIds: [...conversationIds] }, container);
        if (!result.ok) {
          logger.error("history.batch.close_failed", { organizationId, chats: conversationIds.length, code: result.error.code });
          return;
        }
        // Constancia por chat, con su id y su código (solo cuando algo falló).
        for (const fallo of result.value.fallos) {
          logger.error("history.batch.close_chat_failed", {
            organizationId,
            conversationId: fallo.conversationId,
            code: fallo.code,
          });
        }
      } catch (error) {
        logger.error("history.batch.close_failed", {
          organizationId,
          chats: conversationIds.length,
          error: error instanceof Error ? error.name : "unknown",
        });
      }
    },

    async baseDisponible() {
      // Una consulta trivial: si la base está cerrada (apagado) o caída, la ruta responde 503 antes de ingerir (D102).
      try {
        await container.client.db.execute("select 1");
        return true;
      } catch {
        return false;
      }
    },

    // Caso de uso de core (R6): la escritura va por la unidad de trabajo del contenedor, no por un repositorio directo.
    // No depende de `container.historyRepo`, así que un contenedor que arrancó con otra versión del código tampoco falla.
    async setChatStates({ organizationId, channelId, states }) {
      const result = await registrarEstadosImportacion({ organizationId, channelId, estados: states }, { uow: container.uow });
      if (!result.ok) throw new Error(`registrarEstadosImportacion: ${result.error.code}`);
      return result.value.resultados;
    },

    async verifyChats({ organizationId, channelId, chats }) {
      const results = await container.historyRepo.verifyChatsForGateway(
        organizationId,
        channelId,
        chats.map((chat) => ({ chatJid: chat.chatJid, oldestProviderId: chat.oldestProviderId, newestProviderId: chat.newestProviderId })),
      );
      return results;
    },

    async listLastAnchors({ organizationId, channelId }) {
      const filas = await container.historyRepo.listLastAnchorsForGateway(organizationId, channelId);
      return filas.map((fila) => ({
        chatKey: fila.chatKey,
        providerMessageId: fila.providerMessageId,
        occurredAt: fila.occurredAt.toISOString(),
      }));
    },

    async listWindowAnchors({ organizationId, channelId, desde }) {
      const filas = await container.historyRepo.listWindowAnchorsForGateway(organizationId, channelId, desde);
      return filas.map((fila) => ({
        chatKey: fila.chatKey,
        providerMessageId: fila.providerMessageId,
        occurredAt: fila.occurredAt.toISOString(),
        fromMe: fila.fromMe,
        senderJid: fila.senderJid,
      }));
    },

    async reportProgress({ organizationId, channelId, progress }) {
      return importState.saveProgress(organizationId, channelId, progress, now());
    },

    async progress({ organizationId, channelId }) {
      if (channelId !== null) {
        const result = await getHistoryProgress({ organizationId, channelId }, { historyImport: importState });
        if (!result.ok) throw new Error(`getHistoryProgress: ${result.error.code}`);
        return result.value ?? emptyHistoryProgress(now());
      }
      const all = await importState.listProgress(organizationId);
      return aggregateHistoryProgress(all, now());
    },

    async control({ organizationId, channelId, command }) {
      if (channelId === null) throw new Error("control: channelId es obligatorio");
      const result = await applyHistoryControl(
        { organizationId, channelId, command },
        { historyImport: importState, clock: { now } },
      );
      if (!result.ok) throw new Error(`applyHistoryControl: ${result.error.code}`);
      const progress = await getHistoryProgress({ organizationId, channelId }, { historyImport: importState });
      if (!progress.ok) throw new Error(`getHistoryProgress: ${progress.error.code}`);
      // Sin latido reciente el gateway no recoge la orden: se avisa para no dar por aplicada una pausa o reanudación.
      const gateway = await container.gateways.findByChannel(organizationId, channelId);
      const ultimoLatido = gateway?.lastHeartbeatAt ?? null;
      const pendiente = ultimoLatido === null || now().getTime() - ultimoLatido.getTime() > GATEWAY_SIN_LATIDO_MS;
      return { ...(progress.value ?? emptyHistoryProgress(now())), pendiente };
    },

    storage: {
      exists: (objectKey) => storage.exists(objectKey),
      readUrl: (objectKey, ttlSeconds) => storage.readUrl(objectKey, ttlSeconds),
    },

    localMedia: {
      write: (objectKey, bytes, mimeType) => storage.putBytes(objectKey, bytes, { mimeType }),
      read: async (objectKey) => {
        if (!(await storage.exists(objectKey))) return null;
        const bytes = await storage.getBytes(objectKey);
        return { bytes, mimeType: "application/octet-stream" };
      },
    },
  };
}
