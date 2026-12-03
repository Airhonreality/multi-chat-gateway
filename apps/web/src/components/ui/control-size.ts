/**
 * Escala de diseño compartida (2.1). Todo control interactivo (botón, campo, selector) usa estas
 * constantes; no se escriben alturas sueltas en los componentes.
 *
 * - `default`: el tamaño de formularios y acciones principales (una sola altura para botón, campo y selector).
 * - `sm`: solo para contextos densos (filas de tabla, barras de la bandeja, bloques de comando). No usar en formularios.
 */
export const CONTROL_HEIGHT = {
  default: "h-10",
  sm: "h-9",
} as const;

/** Título de página: la única clase de `h1` de las pantallas de aplicación. */
export const PAGE_TITLE_CLASS = "text-2xl font-semibold tracking-tight";

/** Título de sección dentro de una página o tarjeta. */
export const SECTION_TITLE_CLASS = "text-lg font-semibold";
