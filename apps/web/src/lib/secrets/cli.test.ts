import { describe, expect, it } from "vitest";
import {
  ensureOpenRouterConnection,
  parseSecretsSetArgs,
  secretValueFromInput,
  summarizeSecretsSet,
} from "./cli";

/*
 * Lógica pura de `pnpm secrets:set`. La clave de prueba es ficticia; las pruebas comprueban que el
 * valor nunca aparece en un mensaje de error, en un argumento aceptado ni en el resumen de salida.
 */

const FAKE_KEY = "sk-or-v1-cli-NO-REAL-0005";

describe("nombres de secreto de IA", () => {
  it("acepta el nombre de cada preset de IA del catálogo", () => {
    for (const name of ["ai.deepseek.api_key", "ai.openai.api_key", "ai.personalizado.api_key"]) {
      expect(parseSecretsSetArgs([name])).toEqual({ kind: "run", name, fromStdin: false });
    }
  });

  it("rechaza un id propio que no esté en el catálogo sin repetirlo", () => {
    const r = parseSecretsSetArgs(["ai.local.api_key"]);
    expect(r.kind).toBe("error");
    expect(JSON.stringify(r)).toContain("ai.deepseek.api_key");
    expect(JSON.stringify(r)).not.toContain("ai.local.api_key");
  });
});

describe("parseSecretsSetArgs", () => {
  it("acepta un nombre del catálogo, con o sin --stdin", () => {
    expect(parseSecretsSetArgs(["ai.openrouter.api_key"])).toEqual({ kind: "run", name: "ai.openrouter.api_key", fromStdin: false });
    expect(parseSecretsSetArgs(["ai.openrouter.api_key", "--stdin"])).toEqual({ kind: "run", name: "ai.openrouter.api_key", fromStdin: true });
  });

  it("rechaza una clave pasada como segundo argumento, sin repetirla", () => {
    const result = parseSecretsSetArgs(["ai.openrouter.api_key", FAKE_KEY]);
    expect(result.kind).toBe("error");
    if (result.kind === "error") expect(result.message).not.toContain(FAKE_KEY);
  });

  it("rechaza la clave como nombre o como opción, sin repetirla", () => {
    for (const argv of [[FAKE_KEY], [`--key=${FAKE_KEY}`], ["--value", FAKE_KEY], [FAKE_KEY, "--stdin"]]) {
      const result = parseSecretsSetArgs(argv);
      expect(result.kind).toBe("error");
      if (result.kind === "error") expect(result.message).not.toContain(FAKE_KEY);
    }
  });

  it("rechaza un nombre que no está en el catálogo y no lo repite", () => {
    const result = parseSecretsSetArgs(["ai.inventado.api_key"]);
    expect(result.kind).toBe("error");
    if (result.kind === "error") expect(result.message).not.toContain("inventado");
  });

  it("sin nombre pide el uso; --help muestra la ayuda", () => {
    expect(parseSecretsSetArgs([]).kind).toBe("error");
    expect(parseSecretsSetArgs(["--help"])).toEqual({ kind: "help" });
  });
});

describe("secretValueFromInput", () => {
  it("quita el salto de línea final y los espacios de los extremos", () => {
    expect(secretValueFromInput(`  ${FAKE_KEY}\r\n`)).toEqual({ ok: true, value: FAKE_KEY });
  });

  it("rechaza el valor vacío sin repetir nada", () => {
    expect(secretValueFromInput("\n")).toEqual({ ok: false, message: "El valor está vacío. No se ha guardado nada." });
    expect(secretValueFromInput("   ").ok).toBe(false);
  });

  it("rechaza un valor demasiado largo", () => {
    expect(secretValueFromInput("x".repeat(5000)).ok).toBe(false);
  });
});

describe("summarizeSecretsSet", () => {
  it("imprime solo huella, versión y resultado; nunca el valor", () => {
    const text = summarizeSecretsSet("ai.openrouter.api_key", {
      ok: true,
      fingerprint: "abcd1234",
      keyVersion: 1,
      replaced: false,
      detail: "OpenRouter aceptó la clave. Modelo de prueba: vendor/alpha.",
    });
    expect(text).toContain("abcd1234");
    expect(text).toContain("guardado");
    expect(text).not.toContain(FAKE_KEY);
  });

  it("un fallo explica el motivo sin valor", () => {
    const text = summarizeSecretsSet("ai.openrouter.api_key", { ok: false, reason: "El proveedor rechazó la clave." });
    expect(text).toBe("No guardado (ai.openrouter.api_key): El proveedor rechazó la clave.");
  });
});

describe("ensureOpenRouterConnection", () => {
  it("añade la conexión preset enlazada a ai.openrouter.api_key si no existe", () => {
    const result = ensureOpenRouterConnection([], new Date("2026-12-15T00:00:00Z"));
    expect(result.added).toBe(true);
    expect(result.connections).toEqual([
      {
        id: "openrouter",
        name: "OpenRouter",
        preset: "openrouter",
        baseUrl: "https://openrouter.ai/api/v1",
        secretName: "ai.openrouter.api_key",
        createdAt: "2026-12-15T00:00:00.000Z",
      },
    ]);
  });

  it("no duplica la conexión si ya existe", () => {
    const first = ensureOpenRouterConnection([], new Date());
    const second = ensureOpenRouterConnection(first.connections, new Date());
    expect(second.added).toBe(false);
    expect(second.connections).toHaveLength(1);
  });
});
