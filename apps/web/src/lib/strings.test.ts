import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Guardia permanente de vocabulario (M-01, M-02, M-08 del plan de usabilidad). Falla si un término
 * técnico, una ruta de documentación, un comando de desarrollo o un sinónimo descartado aparece en
 * `strings.ts`, salvo en una línea con el marcador `lista-blanca:` (motivo en docs/ux-review/glosario.md).
 */
const STRINGS_PATH = fileURLToPath(new URL("./strings.ts", import.meta.url));
const MARCADOR_LISTA_BLANCA = "lista-blanca:";

const LISTA_NEGRA: ReadonlyArray<{ id: string; pattern: RegExp; flags: "" | "i" }> = [
  { id: "M-01", pattern: /SETUP_TOKEN|Baileys|Vercel|Neon|Inngest|Ably|Verify token|Access token|App Secret/, flags: "" },
  { id: "M-02", pattern: /docs\/|pnpm |setup:[a-z]|\bola 2\b/, flags: "" },
  { id: "M-08", pattern: /instancia|agencia|equipo/, flags: "i" },
];

const lineas = readFileSync(STRINGS_PATH, "utf8").split("\n");

describe("strings.ts: vocabulario de usuario (M-01, M-02, M-08)", () => {
  it.each(LISTA_NEGRA)("$id: ningún término prohibido fuera de la lista blanca", ({ id, pattern, flags }) => {
    const re = new RegExp(pattern.source, flags);
    const infracciones = lineas
      .map((linea, i) => ({ linea, numero: i + 1 }))
      .filter(({ linea }) => re.test(linea) && !linea.includes(MARCADOR_LISTA_BLANCA))
      .map(({ linea, numero }) => `${numero}: ${linea.trim()}`);
    expect(infracciones, `${id}: términos prohibidos en strings.ts`).toEqual([]);
  });

  it("cada entrada de la lista blanca indica su motivo", () => {
    const sinMotivo = lineas
      .map((linea, i) => ({ linea, numero: i + 1 }))
      .filter(({ linea }) => linea.includes(MARCADOR_LISTA_BLANCA))
      .filter(({ linea }) => linea.split(MARCADOR_LISTA_BLANCA)[1]?.trim().length === 0)
      .map(({ numero }) => numero);
    expect(sinMotivo).toEqual([]);
  });
});
