import { describe, expect, it } from "vitest";
import { AgentesAdminError } from "@agency/core";
import { strings } from "@/lib/strings";
import { estadoAgente, estadoFlujo, formatoVersion, mensajeDeError, nombresDeSecretos, rellenar } from "./view";

const T = strings.agentesPage;

describe("formato de versión y estados", () => {
  it("muestra la versión publicada como vN y un texto propio si no hay versión", () => {
    expect(formatoVersion(3)).toBe("v3");
    expect(formatoVersion(null)).toBe(T.agentes.noVersion);
  });

  it("distingue agente publicado de agente sin versión publicada", () => {
    expect(estadoAgente(1)).toBe(T.agentes.published);
    expect(estadoAgente(null)).toBe(T.agentes.notPublished);
  });

  it("muestra activo o inactivo para un flujo", () => {
    expect(estadoFlujo(true)).toBe(T.flujos.active);
    expect(estadoFlujo(false)).toBe(T.flujos.inactive);
  });
});

describe("rellenar", () => {
  it("sustituye las variables conocidas y deja las desconocidas tal cual", () => {
    expect(rellenar("Flujo {slug} v{version}", { slug: "atencion", version: 2 })).toBe("Flujo atencion v2");
    expect(rellenar("Hola {nombre}", {})).toBe("Hola {nombre}");
  });
});

describe("nombresDeSecretos", () => {
  it("devuelve solo los nombres de las referencias con forma válida", () => {
    const refs: unknown[] = [
      { campo: "token", secreto: "mcp.srv.token" },
      { campo: "otro" },
      null,
      "texto suelto",
    ];
    expect(nombresDeSecretos(refs)).toEqual(["mcp.srv.token"]);
  });

  it("devuelve lista vacía sin referencias", () => {
    expect(nombresDeSecretos([])).toEqual([]);
  });
});

describe("mensajeDeError", () => {
  it("traduce VERSION_NO_PUBLICADA a un mensaje claro con el slug", () => {
    const error = new AgentesAdminError("VERSION_NO_PUBLICADA", "x");
    expect(mensajeDeError(error, "atencion")).toBe(rellenar(T.flujos.noVersion, { slug: "atencion" }));
  });

  it("traduce el rechazo de herramientas de escritura", () => {
    const error = new AgentesAdminError("HERRAMIENTA_NO_SOLO_LECTURA", "x");
    expect(mensajeDeError(error)).toBe(T.herramientas.writeRejected);
  });

  it("no filtra errores que no son de dominio", () => {
    expect(mensajeDeError(new Error("connect ECONNREFUSED postgres://usuario:clave@host"))).toBe(T.genericError);
  });
});
