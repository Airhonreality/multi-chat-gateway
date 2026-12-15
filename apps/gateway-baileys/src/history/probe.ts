import * as fs from "node:fs/promises";
import type { Logger } from "pino";
import { maskJid } from "./identity";

/**
 * Petición controlada de historial bajo demanda ("sonda"). Permite pedir un chat concreto, con la identidad
 * (@lid o número) y el cursor elegidos, para diagnosticar. Pasa por la misma cola y lanes que el backfill
 * (ver HistoryService.requestProbe) y no cambia cursores ni estado de chats: las respuestas no se encolan.
 */

export interface ProbeRequest {
  /** Identificador único de la sonda (clave natural en la cola: repetirlo no crea otra petición). */
  id: string;
  /** JID con el que se pide: `<lid>@lid` o `<numero>@s.whatsapp.net`. Se usa tal cual, sin resolver. */
  jid: string;
  /** Id del mensaje cursor (la clave del mensaje a partir del cual se pide hacia atrás). */
  cursorKey: string;
  /** Si el mensaje cursor es propio (fromMe). */
  cursorFromMe: boolean;
  /** Timestamp del cursor en SEGUNDOS, como exige WhatsApp en este campo (ver backfillStep). */
  cursorTs: number;
  /** Número de mensajes a pedir (1–50). */
  limit: number;
}

/** Forma de la clave del mensaje cursor que se pasa a fetchMessageHistory. */
export interface ProbeCursorKey {
  remoteJid: string;
  fromMe: boolean;
  id: string;
}

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
/** Por encima de este valor un timestamp no puede ser de segundos (1e11 s está en el año 5138). */
const MAX_SECONDS = 1e11;

/**
 * Valida una petición de sonda leída de un fichero de comandos. Lanza un Error con el motivo si no es válida.
 * No acepta milisegundos: un cursor en ms devuelve la ventana reciente (ver backfillStep).
 */
export function parseProbeRequest(input: unknown): ProbeRequest {
  if (typeof input !== "object" || input === null) throw new Error("la sonda debe ser un objeto JSON");
  const raw = input as Record<string, unknown>;

  const id = raw.id;
  if (typeof id !== "string" || !ID_PATTERN.test(id)) throw new Error("id: 1–64 caracteres [A-Za-z0-9_-]");

  const jid = raw.jid;
  if (typeof jid !== "string" || !(jid.endsWith("@lid") || jid.endsWith("@s.whatsapp.net"))) {
    throw new Error("jid: debe terminar en @lid o @s.whatsapp.net");
  }

  const cursorKey = raw.cursorKey;
  if (typeof cursorKey !== "string" || cursorKey.length === 0) throw new Error("cursorKey: id de mensaje no vacío");

  const cursorFromMe = raw.cursorFromMe;
  if (typeof cursorFromMe !== "boolean") throw new Error("cursorFromMe: booleano");

  const cursorTs = raw.cursorTs;
  if (typeof cursorTs !== "number" || !Number.isInteger(cursorTs) || cursorTs <= 0) {
    throw new Error("cursorTs: entero positivo en segundos");
  }
  if (cursorTs >= MAX_SECONDS) throw new Error("cursorTs parece milisegundos; debe ir en segundos");

  const limit = raw.limit;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw new Error("limit: entero entre 1 y 50");
  }

  return { id, jid, cursorKey, cursorFromMe, cursorTs, limit };
}

/** Clave del mensaje cursor para fetchMessageHistory. El timestamp no va aquí: se pasa aparte, en segundos. */
export function probeCursorKey(request: ProbeRequest): ProbeCursorKey {
  return { remoteJid: request.jid, fromMe: request.cursorFromMe, id: request.cursorKey };
}

/**
 * Lee y consume el fichero de comandos de sondas (`<dataDir>/history-probe.json`). Lo reclama con un renombrado
 * (atómico), valida su contenido y lo encola. Un fichero no válido se registra y se descarta. Sin fichero, no hace nada.
 */
export async function takeProbeCommand(
  file: string,
  requestProbe: (request: ProbeRequest) => boolean,
  logger: Logger,
): Promise<void> {
  const claimed = `${file}.taken`;
  try {
    await fs.rename(file, claimed);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  try {
    const request = parseProbeRequest(JSON.parse(await fs.readFile(claimed, "utf8")));
    const queued = requestProbe(request);
    logger.info({ probeId: request.id, queued, requestJid: maskJid(request.jid), cursorTs: request.cursorTs, limit: request.limit }, "history.probe_queued");
  } catch (error) {
    logger.warn({ error: error instanceof Error ? error.message : String(error) }, "history.probe_rejected");
  } finally {
    await fs.rm(claimed, { force: true });
  }
}
