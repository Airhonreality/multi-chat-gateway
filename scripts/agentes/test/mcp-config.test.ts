import { describe, expect, it } from "vitest";
import { comandosPermitidosDesde, problemasConfigMcp, resolverConfigMcp, variablesFaltantes, variablesReferenciadas } from "../mcp-config";

const HTTP = {
  transporte: "http",
  url: "https://docs.example.test/mcp",
  cabeceras: [{ cabecera: "Authorization", desdeEntorno: "DOCS_TOKEN" }],
};

const STDIO = {
  transporte: "stdio",
  comando: "node",
  argumentos: ["servidor.js"],
  entorno: [{ variable: "API_URL", desdeEntorno: "DOCS_API_URL" }],
};

describe("problemasConfigMcp", () => {
  it("acepta configuraciones http y stdio con referencias al entorno", () => {
    expect(problemasConfigMcp(HTTP)).toEqual([]);
    expect(problemasConfigMcp(STDIO)).toEqual([]);
  });

  it("rechaza cabeceras en forma de objeto (valor literal) sin mostrar el valor", () => {
    const problemas = problemasConfigMcp({ ...HTTP, cabeceras: { Authorization: "Bearer SECRETO-LITERAL-1" } });
    expect(problemas).toHaveLength(1);
    expect(problemas[0]).toContain("cabeceras");
    expect(problemas.join(" ")).not.toContain("SECRETO-LITERAL-1");
  });

  it("rechaza una entrada con valor literal junto a la referencia, sin mostrar el valor", () => {
    const problemas = problemasConfigMcp({ ...HTTP, cabeceras: [{ cabecera: "Authorization", desdeEntorno: "X_VAR", valor: "Bearer SECRETO-2" }] });
    expect(problemas[0]).toContain("cabeceras[0]");
    expect(problemas.join(" ")).not.toContain("SECRETO-2");
  });

  it("rechaza nombres de cabecera o variables no válidos", () => {
    expect(problemasConfigMcp({ ...HTTP, cabeceras: [{ cabecera: "Mal Nombre", desdeEntorno: "X" }] })[0]).toContain("cabeceras[0]");
    expect(problemasConfigMcp({ ...HTTP, cabeceras: [{ cabecera: "Authorization", desdeEntorno: "con-guion" }] })[0]).toContain("cabeceras[0]");
  });

  it("rechaza URL http que no es local y transporte desconocido", () => {
    expect(problemasConfigMcp({ ...HTTP, url: "http://remoto.example.test/mcp" }).length).toBeGreaterThan(0);
    expect(problemasConfigMcp({ transporte: "websocket", url: "https://x.test" }).length).toBeGreaterThan(0);
  });

  it("rechaza comandos stdio con metacaracteres de shell, sin repetirlos", () => {
    const problemas = problemasConfigMcp({ transporte: "stdio", comando: "node; rm -rf /", argumentos: [] });
    expect(problemas.length).toBeGreaterThan(0);
    expect(problemas.join(" ")).not.toContain("rm -rf");
  });

  it("rechaza una configuración que no es objeto", () => {
    expect(problemasConfigMcp("texto")).toEqual(["config: debe ser un objeto"]);
  });

  it("la forma guardada no contiene claves que la capa de persistencia rechace", async () => {
    const { findSecretsInConfig } = await import("../../../packages/db/src/agent-config");
    expect(findSecretsInConfig(HTTP)).toEqual([]);
    expect(findSecretsInConfig(STDIO)).toEqual([]);
  });
});

describe("referencias al entorno", () => {
  it("lista las variables referenciadas y las que faltan, sin valores", () => {
    expect(variablesReferenciadas(HTTP)).toEqual(["DOCS_TOKEN"]);
    expect(variablesFaltantes(HTTP, {})).toEqual(["DOCS_TOKEN"]);
    expect(variablesFaltantes(HTTP, { DOCS_TOKEN: "" })).toEqual(["DOCS_TOKEN"]);
    expect(variablesFaltantes(HTTP, { DOCS_TOKEN: "v" })).toEqual([]);
  });

  it("resuelve a registros para el adaptador MCP en una copia; la configuración guardada no cambia", () => {
    const resuelta = resolverConfigMcp(HTTP, { DOCS_TOKEN: "Bearer TOKEN-1" });
    expect(resuelta).toEqual({ transporte: "http", url: HTTP.url, cabeceras: { Authorization: "Bearer TOKEN-1" } });
    expect(HTTP.cabeceras).toEqual([{ cabecera: "Authorization", desdeEntorno: "DOCS_TOKEN" }]);
  });

  it("resolver stdio produce el registro de entorno", () => {
    expect(resolverConfigMcp(STDIO, { DOCS_API_URL: "http://x" })).toMatchObject({ entorno: { API_URL: "http://x" } });
  });

  it("resolver con una variable faltante lanza y nombra la variable, no un valor", () => {
    expect(() => resolverConfigMcp(HTTP, {})).toThrow("DOCS_TOKEN");
  });
});

describe("comandosPermitidosDesde", () => {
  it("lee la lista blanca de AGENTES_MCP_COMANDOS separada por comas", () => {
    expect(comandosPermitidosDesde({ AGENTES_MCP_COMANDOS: " node, npx ,, " })).toEqual(["node", "npx"]);
    expect(comandosPermitidosDesde({})).toEqual([]);
  });
});
