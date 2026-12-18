/**
 * Logger que Baileys usa en el socket. Baileys registra cada `stream:error` como nivel 50 ("stream errored out").
 * El código 515 (restartRequired) llega justo después de vincular: Baileys pide reiniciar la conexión. Es el paso
 * normal, así que se registra como warn con su motivo. Cualquier otro código, y cualquier otro error, sigue en nivel 50.
 */
import type { SocketConfig } from "@whiskeysockets/baileys";

type ILogger = SocketConfig["logger"];

export const MOTIVO_RESTART_TRAS_VINCULAR = "restart_requerido_tras_vincular";
export const CODIGO_RESTART_REQUERIDO = "515";
const MENSAJE_STREAM_ERROR = "stream errored out";

function esRestartTrasVincular(obj: unknown, msg: string | undefined): boolean {
  if (msg !== MENSAJE_STREAM_ERROR) return false;
  const nodo = (obj as { fullErrorNode?: { attrs?: Record<string, unknown> } } | null | undefined)?.fullErrorNode;
  return String(nodo?.attrs?.code ?? "") === CODIGO_RESTART_REQUERIDO;
}

export function loggerParaBaileys(base: ILogger): ILogger {
  const envolver = (l: ILogger): ILogger => ({
    get level() {
      return l.level;
    },
    set level(valor: string) {
      l.level = valor;
    },
    child: (bindings) => envolver(l.child(bindings)),
    trace: (obj, msg) => l.trace(obj, msg),
    debug: (obj, msg) => l.debug(obj, msg),
    info: (obj, msg) => l.info(obj, msg),
    warn: (obj, msg) => l.warn(obj, msg),
    error: (obj, msg) => {
      if (esRestartTrasVincular(obj, msg)) {
        l.warn({ motivo: MOTIVO_RESTART_TRAS_VINCULAR, codigo: CODIGO_RESTART_REQUERIDO }, msg);
      } else {
        l.error(obj, msg);
      }
    },
  });
  return envolver(base);
}
