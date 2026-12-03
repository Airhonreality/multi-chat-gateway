import type { HistoryMediaKind } from "@agency/contracts";

/** Medio de un mensaje tal como lo pinta la UI (sin el detalle interno del almacenamiento). */
export interface MessageMediaView {
  kind: HistoryMediaKind;
  mimeType: string;
  fileName: string | null;
  fileSize: number | null;
  /** Clave en el almacenamiento; la UI la pide como /api/media/<key>. Null = no disponible. */
  objectKey: string | null;
  voiceNote: boolean;
  /** Motivo corto cuando el medio no se pudo obtener de WhatsApp. */
  unavailableReason: string | null;
}

/** Cita de un mensaje: texto del citado si existe en la conversación o si se guardó con el mensaje. */
export interface MessageQuoteView {
  text: string | null;
}
