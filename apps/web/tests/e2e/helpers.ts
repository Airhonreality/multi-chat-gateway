/**
 * Fila de conversación: su nombre accesible empieza por el nombre del contacto y sigue la hora.
 * Así "Ana García 1" no coincide con "Ana García 17".
 */
export function conversationRowMatcher(name: string): RegExp {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escaped}\\s\\d{2}:\\d{2}`);
}
