import { randomInt } from "node:crypto";

/** Alfabeto sin caracteres ambiguos (0/O, 1/l/I) para que la contraseña se pueda copiar y leer a mano. */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";

/** Contraseña temporal aleatoria con `randomInt` (criptográfico). 16 caracteres por defecto. */
export function generateTemporaryPassword(length = 16): string {
  let out = "";
  for (let i = 0; i < length; i += 1) out += ALPHABET[randomInt(ALPHABET.length)];
  return out;
}
