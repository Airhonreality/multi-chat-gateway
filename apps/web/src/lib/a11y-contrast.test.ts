import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/* Examen QA A11Y-02: contraste WCAG 2.1 AA (4,5:1 para texto normal) de los tokens de estado
   success, warning, info y destructive sobre el fondo, y del texto de destructive sobre su fondo
   (botón destructivo). Lee los valores HSL reales de globals.css en modo claro y oscuro. */

const CSS = readFileSync(fileURLToPath(new URL("../app/globals.css", import.meta.url)), "utf8");

/** Variables `--nombre: H S% L%;` de un bloque (":root" o ".dark"). */
function tokensOf(selector: ":root" | ".dark"): Record<string, string> {
  const start = CSS.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no encuentro el bloque ${selector}`);
  const end = CSS.indexOf("}", start);
  const block = CSS.slice(start, end);
  const out: Record<string, string> = {};
  for (const match of block.matchAll(/--([a-z-]+):\s*([^;]+);/g)) out[match[1]!] = match[2]!.trim();
  return out;
}

/** HSL (grados, %, %) a RGB 0-1. */
function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const sat = s / 100;
  const lig = l / 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = sat * Math.min(lig, 1 - lig);
  const f = (n: number) => lig - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0), f(8), f(4)];
}

function parseHsl(value: string): [number, number, number] {
  const m = value.match(/^(-?\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)%\s+(\d+(?:\.\d+)?)%$/);
  if (!m) throw new Error(`token HSL no reconocido: "${value}"`);
  return hslToRgb(Number(m[1]), Number(m[2]), Number(m[3]));
}

function luminance([r, g, b]: [number, number, number]): number {
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(fg: string, bg: string): number {
  const l1 = luminance(parseHsl(fg));
  const l2 = luminance(parseHsl(bg));
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

const PAIRS: Array<{ name: string; fg: string; bg: string }> = [
  { name: "success sobre fondo", fg: "success", bg: "background" },
  { name: "warning sobre fondo", fg: "warning", bg: "background" },
  { name: "info sobre fondo", fg: "info", bg: "background" },
  { name: "destructive sobre fondo", fg: "destructive", bg: "background" },
  { name: "texto de botón destructivo", fg: "destructive-foreground", bg: "destructive" },
];

describe("A11Y-02 contraste de tokens de estado (WCAG AA, texto normal 4,5:1)", () => {
  for (const [mode, selector] of [
    ["claro", ":root"],
    ["oscuro", ".dark"],
  ] as const) {
    const tokens = tokensOf(selector);
    for (const pair of PAIRS) {
      it(`${pair.name} en modo ${mode}`, () => {
        const fg = tokens[pair.fg];
        const bg = tokens[pair.bg];
        expect(fg, `falta --${pair.fg} en ${selector}`).toBeDefined();
        expect(bg, `falta --${pair.bg} en ${selector}`).toBeDefined();
        const ratio = contrast(fg!, bg!);
        expect(ratio, `${pair.name}: ${ratio.toFixed(2)}:1 (${fg} sobre ${bg})`).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
});
