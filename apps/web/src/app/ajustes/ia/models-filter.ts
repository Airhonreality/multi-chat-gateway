import type { ProviderModel } from "@agency/llm-provider";

/*
 * Lógica pura de la tabla de modelos (búsqueda, filtro "soporta herramientas" y formato). Sin React:
 * se prueba con vitest. Los modelos se buscan por id y por nombre, sin distinguir mayúsculas.
 */

export interface ModelFilter {
  query: string;
  onlyWithTools: boolean;
}

export function filterModels(models: readonly ProviderModel[], filter: ModelFilter): ProviderModel[] {
  const needle = filter.query.trim().toLocaleLowerCase("es-ES");
  return models.filter((m) => {
    if (filter.onlyWithTools && !m.supportsTools) return false;
    if (needle === "") return true;
    return m.id.toLocaleLowerCase("es-ES").includes(needle) || m.name.toLocaleLowerCase("es-ES").includes(needle);
  });
}

const NUMBER = new Intl.NumberFormat("es-ES");
const PRICE = new Intl.NumberFormat("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 4 });

/** Ventana de contexto en tokens, o guion si el proveedor no la informa. */
export function formatContext(tokens: number | null): string {
  return tokens === null ? "—" : `${NUMBER.format(tokens)} tokens`;
}

/** Precio en USD por millón de tokens, o "No informado" si el proveedor no lo da. */
export function formatUsdPerMillion(usd: number | null): string {
  return usd === null ? "No informado" : `${PRICE.format(usd)} USD`;
}
