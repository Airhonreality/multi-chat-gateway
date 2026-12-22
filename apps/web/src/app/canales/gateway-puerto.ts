/*
 * Puerto del gateway de WhatsApp (lógica pura). MCG_GATEWAY_PORT lo fija un perfil de prueba aparte
 * (scripts/launcher/multichatgateway.sh --perfil). Sin variable vale el puerto de siempre, 8080.
 *
 * Un valor definido y no válido NO se cambia en silencio por 8080: un perfil mal configurado no debe acabar
 * arrancando (o consultando) el gateway de uso diario. El arranque se niega con el motivo.
 */

/** Puerto del gateway de uso diario, y el que se usa si MCG_GATEWAY_PORT no está definida. */
export const PUERTO_GATEWAY_DEFECTO = 8080;

export type PuertoGateway = { ok: true; puerto: number } | { ok: false; error: string };

/** Lee MCG_GATEWAY_PORT: vacía o ausente = 8080; número entre 1 y 65535 = ese; cualquier otra cosa = error. */
export function interpretarPuertoGateway(valor: string | undefined): PuertoGateway {
  const limpio = valor?.trim() ?? "";
  if (limpio === "") return { ok: true, puerto: PUERTO_GATEWAY_DEFECTO };
  const numero = Number(limpio);
  if (!/^\d{1,5}$/.test(limpio) || numero < 1 || numero > 65535) {
    return { ok: false, error: "MCG_GATEWAY_PORT no es un puerto válido (de 1 a 65535)." };
  }
  return { ok: true, puerto: numero };
}
