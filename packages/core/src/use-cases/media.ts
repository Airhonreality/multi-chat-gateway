import {
  MediaObjectKey,
  MediaUploadAbort,
  MediaUploadComplete,
  MediaUploadPlanRequest,
  type MediaUploadPlan,
} from "@agency/contracts";
import type { UseCaseResult } from "../application";
import type { MediaObjectPort, MediaStoragePort } from "../ports";
import { err, ok } from "../ports";
import { mediaKeyPrefix } from "./history";

/* ------------------------------------------------------------------ */
/*  Subida de medios (docs/08-plan-historial-completo.md §3.4 y §13.1) */
/* ------------------------------------------------------------------ */

export interface MediaUseCaseDeps {
  media: MediaStoragePort;
  /** Registro en base (media_objects). Opcional: sin él, solo se usa el almacenamiento. */
  mediaObjects?: MediaObjectPort;
}

export interface PlanMediaUploadInput {
  organizationId: string;
  /** Petición sin validar; se valida con MediaUploadPlanRequest. */
  request: unknown;
}

/**
 * Plan de subida de un medio. La clave es `media/<organizationId>/<sha256>`, así que si el archivo ya
 * existe (mismo contenido, aunque venga de otro chat) no se sube nada: `alreadyStored = true`.
 * El núcleo nunca conoce el proveedor de almacenamiento: solo habla con MediaStoragePort.
 */
export async function planMediaUpload(
  input: PlanMediaUploadInput,
  deps: MediaUseCaseDeps,
): Promise<UseCaseResult<MediaUploadPlan>> {
  const request = MediaUploadPlanRequest.safeParse(input.request);
  if (!request.success) {
    return err({ code: "INVALID_INPUT", message: "Petición de subida de medio no válida" });
  }
  const key = MediaObjectKey.safeParse(`media/${input.organizationId}/${request.data.sha256}`);
  if (!key.success) {
    return err({ code: "INVALID_INPUT", message: "No se pudo construir la clave del medio" });
  }
  const objectKey = key.data;

  if (await deps.media.exists(objectKey)) {
    await deps.mediaObjects?.record(input.organizationId, {
      objectKey,
      sha256: request.data.sha256,
      mimeType: request.data.mimeType,
      fileSize: request.data.fileSize,
      status: "stored",
      uploadId: null,
    });
    return ok({ objectKey, alreadyStored: true, mode: null, uploadId: null, partSize: null, parts: [] });
  }

  const plan = await deps.media.planUpload(objectKey, {
    fileSize: request.data.fileSize,
    mimeType: request.data.mimeType,
  });
  if (!plan.alreadyStored) {
    await deps.mediaObjects?.record(input.organizationId, {
      objectKey,
      sha256: request.data.sha256,
      mimeType: request.data.mimeType,
      fileSize: request.data.fileSize,
      status: "uploading",
      uploadId: plan.uploadId,
    });
  }
  return ok({
    objectKey,
    alreadyStored: plan.alreadyStored,
    mode: plan.mode,
    uploadId: plan.uploadId,
    partSize: plan.partSize,
    parts: plan.parts,
  });
}

export interface CompleteMediaUploadInput {
  organizationId: string;
  /** Petición sin validar; se valida con MediaUploadComplete. */
  request: unknown;
}

/**
 * Cierra la subida (multipart o local). Comprueba que la clave pertenece a la organización y que el
 * objeto existe tras cerrar; si no, devuelve NOT_FOUND en lugar de dar el medio por guardado.
 */
export async function completeMediaUpload(
  input: CompleteMediaUploadInput,
  deps: MediaUseCaseDeps,
): Promise<UseCaseResult<{ objectKey: string; stored: true }>> {
  const parsed = MediaUploadComplete.safeParse(input.request);
  if (!parsed.success) {
    return err({ code: "INVALID_INPUT", message: "Petición de cierre de subida no válida" });
  }
  const { objectKey, uploadId, parts } = parsed.data;
  if (!objectKey.startsWith(mediaKeyPrefix(input.organizationId))) {
    return err({ code: "SCOPE_MISMATCH", message: "La clave del medio no pertenece a la organización" });
  }

  await deps.media.completeUpload(objectKey, { uploadId, parts });
  if (!(await deps.media.exists(objectKey))) {
    return err({ code: "NOT_FOUND", message: "El medio no está almacenado tras completar la subida" });
  }
  await deps.mediaObjects?.setStatus(input.organizationId, objectKey, "stored");
  return ok({ objectKey, stored: true });
}

export interface AbortMediaUploadInput {
  organizationId: string;
  request: unknown;
}

/**
 * Cancela una subida multipart abierta. Solo acepta claves de la organización del gateway; si no hay
 * `uploadId` (subida de una parte o local) es un no-op.
 */
export async function abortMediaUpload(
  input: AbortMediaUploadInput,
  deps: MediaUseCaseDeps,
): Promise<UseCaseResult<{ objectKey: string; aborted: boolean }>> {
  const parsed = MediaUploadAbort.safeParse(input.request);
  if (!parsed.success) {
    return err({ code: "INVALID_INPUT", message: "Petición de cancelación de subida no válida" });
  }
  const { objectKey, uploadId } = parsed.data;
  if (!objectKey.startsWith(mediaKeyPrefix(input.organizationId))) {
    return err({ code: "SCOPE_MISMATCH", message: "La clave del medio no pertenece a la organización" });
  }
  if (uploadId === null) return ok({ objectKey, aborted: false });
  await deps.media.abortUpload(objectKey, uploadId);
  await deps.mediaObjects?.setStatus(input.organizationId, objectKey, "missing");
  return ok({ objectKey, aborted: true });
}
