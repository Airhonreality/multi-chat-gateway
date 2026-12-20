/**
 * Hora de los mensajes de WhatsApp (unidad 2d, D69): el único conversor de `messageTimestamp` a segundos. WhatsApp lo
 * entrega como número, como Long de protobuf ({low, high, unsigned} o con toNumber()) o, si el mensaje pasó por JSON
 * (la cola guarda el WAMessage), como texto numérico. El socket, el gateway y el mapper del historial lo usan, así que
 * ninguno vuelve a convertir a mano ni a fechar un mensaje sin hora en 1970.
 */

/*
 * Rango fijo de una marca válida, en segundos (no depende del reloj del proceso):
 * - Cota inferior 1.000.000.000 (2001-09-09T01:46:40Z). WhatsApp existe desde 2009, así que ninguna hora real queda por
 *   debajo; excluye 0, los valores pequeños y los de 1970 (errores de unidad o de cero).
 * - Cota superior 4.102.444.800 (2100-01-01T00:00:00Z, exclusiva). Ningún mensaje ya enviado tiene una hora posterior a
 *   2100. Además, una marca en milisegundos de cualquier fecha posterior al 19-02-1970 (4,1e9 ms) ya supera esta cota,
 *   así que una marca en ms nunca entra por error: queda fuera y el mensaje sigue el camino de hora inválida.
 */
const MARCA_MIN_S = 1_000_000_000;
const MARCA_MAX_S = 4_102_444_800;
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
 * Hora de un mensaje en segundos, o null si no hay una hora válida: falta, no es un entero o cae fuera del rango fijo
 * de marcas válidas (ver arriba). Es la única regla para el cursor del historial y para la hora de los mensajes. Quien
 * recibe null decide la política: en vivo, la hora de recepción con aviso; en historial, el mensaje no se importa (ver
 * src/history/mapper.ts).
 */
export function segundosDeMensaje(valor: unknown): number | null {
  const segundos = numeroDeWhatsApp(valor);
  if (segundos === null || !Number.isInteger(segundos)) return null;
  if (segundos < MARCA_MIN_S || segundos >= MARCA_MAX_S) return null;
  return segundos;
}
