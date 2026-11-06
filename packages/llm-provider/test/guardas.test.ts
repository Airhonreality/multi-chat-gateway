import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** Ningún archivo del paquete contiene una clave con formato real ni llama a la red en las pruebas. */
const ROOT = join(__dirname, "..");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === "node_modules") return [];
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

describe("higiene del paquete llm-provider", () => {
  const sources = files(ROOT).filter((f) => f.endsWith(".ts"));

  it("no contiene claves con formato real", () => {
    for (const file of sources) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(/sk-ant-[A-Za-z0-9_-]{10,}/);
    }
  });

  it("no importa SDKs de proveedor", () => {
    for (const file of sources) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(/from\s+["'](@anthropic-ai\/sdk|openai|ai)["']/);
    }
  });
});
