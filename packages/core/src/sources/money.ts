import { err, ok, type Result } from "../ports";

/**
 * Importes en unidades menores (céntimos) como bigint. Nunca se usan flotantes para dinero.
 * El exponente (decimales de la moneda) determina cuántos dígitos fraccionarios caben.
 */

/** Moneda admitida y su exponente ISO 4217 (número de decimales). Lista cerrada y versionable. */
export const CURRENCY_EXPONENTS: Readonly<Record<string, number>> = {
  EUR: 2,
  USD: 2,
  GBP: 2,
  CHF: 2,
  MXN: 2,
  COP: 2,
  ARS: 2,
  CLP: 0,
  JPY: 0,
};

export function currencyExponent(code: string): number | null {
  return Object.prototype.hasOwnProperty.call(CURRENCY_EXPONENTS, code) ? (CURRENCY_EXPONENTS[code] ?? null) : null;
}

export type MoneyParseError = "EMPTY" | "NOT_NUMERIC" | "NEGATIVE" | "AMBIGUOUS" | "PRECISION_LOSS";

/** Dígitos con separadores de miles en grupos de tres ("1.200", "12.345.678") o solo dígitos. */
function isGrouped(text: string): boolean {
  return /^\d+$/.test(text) || /^\d{1,3}([.,]\d{3})+$/.test(text);
}

/**
 * Convierte un texto o número JSON a unidades menores.
 * Reglas de separadores:
 * - Si aparecen "." y "," a la vez, el último es decimal y el otro separa miles.
 * - Si aparece solo un tipo y más de una vez, son separadores de miles.
 * - Si aparece una sola vez: con exactamente 3 dígitos después se lee como miles ("1.200" = 1200);
 *   en otro caso es decimal. Esta regla es ambigua para "0,500" (se lee como 500); queda documentada.
 * Los decimales sobrantes solo se aceptan si son ceros.
 */
export function parseMoneyToMinor(input: string | number, exponent: number): Result<bigint, MoneyParseError> {
  let s = typeof input === "number" ? (Number.isFinite(input) ? String(input) : "") : input;
  s = s.replace(/[\s\u00a0]/g, "").replace(/^[€$£]|[€$£]$/g, "");
  if (s === "") return err("EMPTY");
  if (s.startsWith("-")) return err("NEGATIVE");
  if (s.startsWith("+")) s = s.slice(1);
  if (!/^[0-9.,]+$/.test(s)) return err("NOT_NUMERIC");

  const hasDot = s.includes(".");
  const hasComma = s.includes(",");
  let intPart: string;
  let fracPart = "";

  if (hasDot && hasComma) {
    const decimalAt = Math.max(s.lastIndexOf("."), s.lastIndexOf(","));
    if (!isGrouped(s.slice(0, decimalAt))) return err("AMBIGUOUS");
    intPart = s.slice(0, decimalAt).replace(/[.,]/g, "");
    fracPart = s.slice(decimalAt + 1);
    if (fracPart.includes(".") || fracPart.includes(",")) return err("AMBIGUOUS");
  } else if (hasDot || hasComma) {
    const sep = hasDot ? "." : ",";
    const count = s.split(sep).length - 1;
    if (count > 1) {
      if (!isGrouped(s)) return err("AMBIGUOUS");
      intPart = s.replace(/[.,]/g, "");
    } else {
      const after = s.slice(s.indexOf(sep) + 1);
      if (after.length === 3) {
        if (!isGrouped(s)) return err("AMBIGUOUS");
        intPart = s.replace(/[.,]/g, "");
      } else {
        intPart = s.slice(0, s.indexOf(sep));
        fracPart = after;
      }
    }
  } else {
    intPart = s;
  }

  if (!/^\d*$/.test(intPart) || !/^\d*$/.test(fracPart)) return err("NOT_NUMERIC");
  if (intPart === "" && fracPart === "") return err("NOT_NUMERIC");
  if (fracPart.length > exponent) {
    if (/[1-9]/.test(fracPart.slice(exponent))) return err("PRECISION_LOSS");
    fracPart = fracPart.slice(0, exponent);
  }
  fracPart = fracPart.padEnd(exponent, "0");
  return ok(BigInt(`${intPart || "0"}${fracPart}`));
}

/** Formatea unidades menores como texto con punto decimal (solo para vistas y mensajes). */
export function formatMinor(amount: bigint, exponent: number): string {
  const negative = amount < BigInt(0);
  const digits = (negative ? -amount : amount).toString().padStart(exponent + 1, "0");
  const whole = exponent === 0 ? digits : digits.slice(0, digits.length - exponent);
  const frac = exponent === 0 ? "" : `.${digits.slice(digits.length - exponent)}`;
  return `${negative ? "-" : ""}${whole}${frac}`;
}
