import { err, ok, type Result } from "../ports";

/**
 * Motor de precios determinista (docs/04, 6.8). Todo en unidades menores (bigint).
 * - Descuento de volumen: tabla ordenada; se aplica el tramo más alto alcanzado.
 * - Descuento manual por línea: nunca supera `maxDiscountBp` de la política.
 * - La línea aplica el mayor de ambos (no se acumulan).
 * - Impuesto sobre el subtotal neto, redondeo mitad hacia arriba.
 * Tasas en puntos básicos (1 bp = 0,01 %): 2100 = 21 %.
 */

const ZERO = BigInt(0);
const TWO = BigInt(2);
export const BP_DENOMINATOR = BigInt(10_000);
export const MAX_LINE_QUANTITY = 10_000;

export interface VolumeTier {
  minQuantity: number;
  discountBp: number;
}

export interface PricingPolicy {
  currency: string;
  taxRateBp: number;
  maxDiscountBp: number;
  volumeTiers: VolumeTier[];
}

export type PricingErrorCode =
  | "INVALID_POLICY"
  | "INVALID_QUANTITY"
  | "INVALID_UNIT_PRICE"
  | "INVALID_DISCOUNT"
  | "DISCOUNT_NOT_AUTHORIZED"
  | "CURRENCY_MISMATCH"
  | "EMPTY_QUOTE";

export interface PricingError {
  code: PricingErrorCode;
  message: string;
}

export interface PriceLineInput {
  unitPriceMinor: bigint;
  quantity: number;
  currency: string;
  /** Descuento pedido manualmente, en puntos básicos. Se valida contra la política. */
  requestedDiscountBp?: number;
}

export interface PricedLine {
  unitPriceMinor: bigint;
  quantity: number;
  grossMinor: bigint;
  discountBp: number;
  discountMinor: bigint;
  netMinor: bigint;
}

export interface PricedQuote {
  currency: string;
  lines: PricedLine[];
  subtotalMinor: bigint;
  discountMinor: bigint;
  taxRateBp: number;
  taxMinor: bigint;
  totalMinor: bigint;
}

const fail = (code: PricingErrorCode, message: string): Result<never, PricingError> => err({ code, message });

function isBp(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= 10_000;
}

/** Comprueba la política. Un tramo por encima del tope o mal ordenado es un error de configuración. */
export function validatePolicy(policy: PricingPolicy): Result<true, PricingError> {
  if (!/^[A-Z]{3}$/.test(policy.currency)) return fail("INVALID_POLICY", "Moneda de la política no válida");
  if (!isBp(policy.taxRateBp)) return fail("INVALID_POLICY", "Tasa de impuesto fuera de rango");
  if (!isBp(policy.maxDiscountBp)) return fail("INVALID_POLICY", "Descuento máximo fuera de rango");
  let previous = 0;
  for (const tier of policy.volumeTiers) {
    if (!Number.isInteger(tier.minQuantity) || tier.minQuantity < 1) return fail("INVALID_POLICY", "Cantidad mínima de tramo no válida");
    if (tier.minQuantity <= previous) return fail("INVALID_POLICY", "Los tramos deben ir en orden creciente");
    if (!isBp(tier.discountBp)) return fail("INVALID_POLICY", "Descuento de tramo fuera de rango");
    if (tier.discountBp > policy.maxDiscountBp) return fail("INVALID_POLICY", "Un tramo supera el descuento máximo");
    previous = tier.minQuantity;
  }
  return ok(true);
}

/** Descuento del tramo más alto alcanzado por la cantidad. 0 si ninguno. */
export function volumeDiscountBp(quantity: number, tiers: readonly VolumeTier[]): number {
  let bp = 0;
  for (const tier of tiers) {
    if (quantity >= tier.minQuantity) bp = tier.discountBp;
  }
  return bp;
}

/** División entera de numerador no negativo con redondeo mitad hacia arriba. */
export function roundHalfUpDiv(numerator: bigint, denominator: bigint): bigint {
  return (numerator + denominator / TWO) / denominator;
}

export function priceLine(input: PriceLineInput, policy: PricingPolicy): Result<PricedLine, PricingError> {
  if (input.currency !== policy.currency) return fail("CURRENCY_MISMATCH", "La línea no está en la moneda de la política");
  if (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > MAX_LINE_QUANTITY) {
    return fail("INVALID_QUANTITY", "La cantidad debe ser un entero entre 1 y 10000");
  }
  if (input.unitPriceMinor < ZERO) return fail("INVALID_UNIT_PRICE", "El precio unitario no puede ser negativo");
  const requested = input.requestedDiscountBp ?? 0;
  if (!isBp(requested)) return fail("INVALID_DISCOUNT", "Descuento fuera de rango");
  if (requested > policy.maxDiscountBp) {
    return fail("DISCOUNT_NOT_AUTHORIZED", `El descuento supera el máximo de ${policy.maxDiscountBp / 100} %`);
  }
  const discountBp = Math.max(requested, volumeDiscountBp(input.quantity, policy.volumeTiers));
  const grossMinor = input.unitPriceMinor * BigInt(input.quantity);
  const discountMinor = roundHalfUpDiv(grossMinor * BigInt(discountBp), BP_DENOMINATOR);
  return ok({
    unitPriceMinor: input.unitPriceMinor,
    quantity: input.quantity,
    grossMinor,
    discountBp,
    discountMinor,
    netMinor: grossMinor - discountMinor,
  });
}

export function priceQuote(inputs: readonly PriceLineInput[], policy: PricingPolicy): Result<PricedQuote, PricingError> {
  const valid = validatePolicy(policy);
  if (!valid.ok) return valid;
  if (inputs.length === 0) return fail("EMPTY_QUOTE", "La cotización no tiene líneas");
  const lines: PricedLine[] = [];
  for (const input of inputs) {
    const priced = priceLine(input, policy);
    if (!priced.ok) return priced;
    lines.push(priced.value);
  }
  const subtotalMinor = lines.reduce((sum, l) => sum + l.netMinor, ZERO);
  const discountMinor = lines.reduce((sum, l) => sum + l.discountMinor, ZERO);
  const taxMinor = roundHalfUpDiv(subtotalMinor * BigInt(policy.taxRateBp), BP_DENOMINATOR);
  return ok({
    currency: policy.currency,
    lines,
    subtotalMinor,
    discountMinor,
    taxRateBp: policy.taxRateBp,
    taxMinor,
    totalMinor: subtotalMinor + taxMinor,
  });
}
