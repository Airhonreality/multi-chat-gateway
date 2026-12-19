/** Formato de precio del catálogo (CG-07). Los importes llegan en unidades menores (priceMinor). */

const LOCALE = "es-ES";

/**
 * Devuelve el precio formateado (p. ej. "12,50 €") o null si el producto no tiene precio o moneda.
 * Si la moneda no es válida para Intl, muestra el importe con el código de moneda tal cual.
 */
export function formatCatalogPrice(priceMinor: bigint | null, currency: string | null): string | null {
  if (priceMinor === null || currency === null || currency.trim() === "") return null;
  const code = currency.trim().toUpperCase();
  try {
    const formatter = new Intl.NumberFormat(LOCALE, { style: "currency", currency: code });
    const digits = formatter.resolvedOptions().maximumFractionDigits ?? 2;
    const amount = Number(priceMinor) / 10 ** digits;
    return formatter.format(amount);
  } catch {
    return `${(Number(priceMinor) / 100).toFixed(2)} ${code}`;
  }
}
