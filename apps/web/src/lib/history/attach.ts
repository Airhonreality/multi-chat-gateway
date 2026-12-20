import { randomBytes } from "node:crypto";
import type { HistoryPorts } from "./ports";

/**
 * Adjunta los puertos de historial al contenedor en vivo, con la huella del cableado que los creó
 * (`wiringId`, ver HISTORY_WIRING_ID). No es enumerable para no aparecer en serializaciones ni en el
 * objeto de dependencias de otros módulos.
 */
export function attachHistoryPorts(container: object, ports: HistoryPorts, wiringId: string): void {
  Object.defineProperty(container, "history", { value: ports, enumerable: false, configurable: true });
  Object.defineProperty(container, "historyWiringId", { value: wiringId, enumerable: false, configurable: true });
}

/** Huella del cableado con el que se adjuntaron los puertos al contenedor, o `undefined` si no hay ninguno. */
export function historyWiringIdOf(container: object): string | undefined {
  return (container as { historyWiringId?: string }).historyWiringId;
}

/**
 * Garantiza un secreto HMAC para las URLs locales. Si `MEDIA_HMAC_SECRET` no está definido, genera
 * uno efímero para este proceso: el adaptador lo usa para firmar y la ruta para verificar, así que
 * coinciden. Las URLs caducan al reiniciar (son de vida corta). Con S3 no hace falta.
 */
export function ensureLocalMediaSecret(env: Record<string, string | undefined> = process.env): void {
  if (env.MEDIA_HMAC_SECRET && env.MEDIA_HMAC_SECRET.length > 0) return;
  if ((env.MEDIA_STORAGE ?? "fs") !== "fs") return;
  env.MEDIA_HMAC_SECRET = randomBytes(32).toString("base64url");
}
