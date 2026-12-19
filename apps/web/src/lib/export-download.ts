/**
 * Exportación de conversaciones desde la bandeja (POST /api/export/conversations).
 * La parte pura (cuerpo de la petición y nombre del archivo) se prueba sin navegador; la descarga
 * crea un enlace temporal con el archivo que devuelve el servidor.
 */

export type ExportScope = "all" | "selected";
export type ExportFormat = "json" | "txt";

export interface ExportRequestBody {
  scope: ExportScope;
  conversationIds?: string[];
  format: ExportFormat;
  timeZone: string;
}

/** Cuerpo de la petición. Con "seleccionados" sin ids no hay nada que pedir: null. */
export function construirPeticionExportacion(
  scope: ExportScope,
  selectedIds: readonly string[],
  format: ExportFormat,
  timeZone: string,
): ExportRequestBody | null {
  if (scope === "selected") {
    const ids = [...new Set(selectedIds)];
    if (ids.length === 0) return null;
    return { scope, conversationIds: ids, format, timeZone };
  }
  return { scope, format, timeZone };
}

/** Nombre del archivo de la cabecera Content-Disposition; null si no viene. */
export function nombreDesdeCabecera(disposition: string | null): string | null {
  if (!disposition) return null;
  const match = /filename="([^"]+)"/.exec(disposition);
  return match ? match[1] : null;
}

export interface ResultadoDescarga {
  ok: boolean;
  /** Conversaciones pedidas que ya no existen (no se exportaron). */
  noEncontradas: number;
  exportadas: number;
  mensajes: number;
}

/** Zona horaria del navegador del operador (la del sistema si el navegador no la informa). */
export function zonaHorariaDelNavegador(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

/**
 * Pide la exportación y dispara la descarga en el navegador. Lanza un error si el servidor
 * responde con fallo; el llamador muestra el aviso.
 */
export async function descargarExportacion(body: ExportRequestBody): Promise<ResultadoDescarga> {
  const res = await fetch("/api/export/conversations", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`export-http-${res.status}`);

  const blob = await res.blob();
  const filename = nombreDesdeCabecera(res.headers.get("content-disposition")) ?? `exportacion-conversaciones.${body.format}`;
  const url = URL.createObjectURL(blob);
  const enlace = document.createElement("a");
  enlace.href = url;
  enlace.download = filename;
  document.body.appendChild(enlace);
  enlace.click();
  enlace.remove();
  URL.revokeObjectURL(url);

  return {
    ok: true,
    noEncontradas: Number(res.headers.get("x-conversaciones-no-encontradas") ?? "0"),
    exportadas: Number(res.headers.get("x-conversaciones-exportadas") ?? "0"),
    mensajes: Number(res.headers.get("x-mensajes-exportados") ?? "0"),
  };
}
