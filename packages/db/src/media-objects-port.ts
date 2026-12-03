import type { MediaObjectPort, MediaObjectState } from "@agency/core";
import type { DrizzleHistoryRepository } from "./history-repo";

/** Adaptador de `MediaObjectPort` (core) sobre la tabla media_objects, vía el repositorio de historial. */
export class DrizzleMediaObjects implements MediaObjectPort {
  constructor(private readonly repo: DrizzleHistoryRepository) {}

  async record(
    organizationId: string,
    input: { objectKey: string; sha256: string; mimeType: string; fileSize: number; status: MediaObjectState; uploadId: string | null },
  ): Promise<void> {
    await this.repo.saveMediaObject({
      organizationId,
      objectKey: input.objectKey,
      sha256: input.sha256,
      mimeType: input.mimeType,
      fileSize: input.fileSize,
      status: input.status,
      uploadId: input.uploadId,
    });
  }

  async setStatus(organizationId: string, objectKey: string, status: MediaObjectState): Promise<void> {
    await this.repo.updateMediaObjectStatus(organizationId, objectKey, status);
  }
}
