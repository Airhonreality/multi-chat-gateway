import type { PricingPolicy } from "./rules";

/**
 * Política de referencia para mock y pruebas. No es una tarifa verificada: el tipo de IVA y los
 * tramos son valores de ejemplo que cada organización reemplaza (docs/04, 6.8, reglas por organización).
 */
export const REFERENCE_PRICING_POLICY: PricingPolicy = {
  currency: "EUR",
  taxRateBp: 2100,
  maxDiscountBp: 1000,
  volumeTiers: [
    { minQuantity: 10, discountBp: 500 },
    { minQuantity: 50, discountBp: 1000 },
  ],
};
