/**
 * Redirección por falta de permiso (NAV-03 / CG-30). Una sección que exige un rol que la sesión no
 * tiene no sirve su contenido: redirige a la bandeja con `?motivo=sin-permiso`, y la bandeja muestra
 * el aviso. Sin sesión no se usa esta ruta: esa situación va a /acceso.
 */
export const MOTIVO_SIN_PERMISO = "sin-permiso";

/** Destino al que se manda a un operador que abre una sección sin permiso. */
export function destinoSinPermiso(): string {
  return `/inbox?motivo=${MOTIVO_SIN_PERMISO}`;
}

/** Lee el motivo de la query (puede llegar repetido) y decide si la bandeja muestra el aviso. */
export function mostrarAvisoSinPermiso(motivo: string | string[] | undefined): boolean {
  const valor = Array.isArray(motivo) ? motivo[0] : motivo;
  return valor === MOTIVO_SIN_PERMISO;
}
