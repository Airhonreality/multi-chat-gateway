/**
 * Hora de los mensajes de WhatsApp (unidad 2d, D69): el único conversor de `messageTimestamp` a segundos. WhatsApp lo
 * entrega como número, como Long de protobuf ({low, high, unsigned} o con toNumber()) o, si el mensaje pasó por JSON
 * (la cola guarda el WAMessage), como texto numérico. El socket, el gateway y el mapper del historial lo usan, así que
 * ninguno vuelve a convertir a mano ni a fechar un mensaje sin hora en 1970.
 */

/** Mayor número de segundos que cabe en una fecha de JavaScript (8,64e15 ms). Más allá, toISOString lanzaría. */
const MAX_SEGUNDOS = 8_640_000_000_000;
const SOLO_DIGITOS = /^\d+$/;
const DOS_A_32 = 4_294_967_296;

/** Número de un valor de WhatsApp (number, texto numérico, Long o con toNumber()); null si no es un número finito. */
function numeroDeWhatsApp(valor: unknown): number | null {
  if (typeof valor === "number") return Number.isFinite(valor) ? valor : null;
  if (typeof valor === "string") return SOLO_DIGITOS.test(valor) ? Number(valor) : null;
  if (valor === null || typeof valor !== "object") return null;
  const largo = valor as { low?: unknown; high?: unknown; unsigned?: unknown; toNumber?: unknown };
  if (typeof largo.low === "number" && typeof largo.high === "number") {
    // Long {low, high, unsigned}: la parte baja se lee sin signo; la alta, sin signo solo si el Long es unsigned.
    const alta = largo.unsigned === true ? largo.high >>> 0 : largo.high;
    const numero = alta * DOS_A_32 + (largo.low >>> 0);
    return Number.isFinite(numero) ? numero : null;
  }
  if (typeof largo.toNumber === "function") {
    const numero: unknown = (valor as { toNumber: () => unknown }).toNumber();
    return typeof numero === "number" && Number.isFinite(numero) ? numero : null;
  }
  return null;
}

/**
 * Hora de un mensaje en segundos, o null si no hay una hora válida. Falta, no finito, negativo, cero (WhatsApp no envía
 * mensajes de 1970) o fuera del rango de una fecha: null. Quien recibe null decide la política: en vivo, la hora de
 * recepción con aviso; en historial, el mensaje no se importa (ver src/gateway.ts y src/history/mapper.ts).
 */
export function segundosDeMensaje(valor: unknown): number | null {
  const segundos = numeroDeWhatsApp(valor);
  if (segundos === null || segundos <= 0 || segundos > MAX_SEGUNDOS) return null;
  return segundos;
}
