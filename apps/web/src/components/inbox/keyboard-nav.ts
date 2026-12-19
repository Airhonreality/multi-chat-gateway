/**
 * Navegación Alt+flechas por la lista (CG-05). Función pura: recibe solo las conversaciones
 * visibles según el filtro de segmento activo, para no saltar a las que el chip oculta.
 */
export function nextVisibleConversationId(
  visibleIds: readonly string[],
  activeId: string | null,
  direction: "next" | "previous",
): string | null {
  if (visibleIds.length === 0) return null;
  const index = activeId === null ? -1 : visibleIds.indexOf(activeId);
  // Sin conversación activa (o activa oculta por el filtro) se empieza por la primera visible.
  if (index === -1) return visibleIds[0];
  const offset = direction === "next" ? 1 : -1;
  return visibleIds[(index + offset + visibleIds.length) % visibleIds.length];
}
