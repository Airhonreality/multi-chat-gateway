import { describe, expect, it } from "vitest";
import { AgentesAdminError } from "../../../packages/core/src/agents-admin/errors";
import { analizarArgumentos, CliError, EXIT, escribirError, escribirResultado, ocultarValores, traducirError } from "../cli";
import { GRUPOS } from "../catalogo";
import { escritorDeCaptura } from "./fakes";

describe("analizarArgumentos", () => {
  it("reconoce grupo, acción, posicionales y opciones con valor (forma --opcion valor y --opcion=valor)", () => {
    const a = analizarArgumentos(["proveedores", "modelos", "openrouter", "--buscar", "claude", "--con-herramientas", "--json"], GRUPOS);
    expect(a).toEqual({
      tipo: "comando",
      grupo: "proveedores",
      accion: "modelos",
      posicionales: ["openrouter"],
      opciones: { buscar: "claude", "con-herramientas": true },
      json: true,
    });
    const b = analizarArgumentos(["agentes", "publicar", "--archivo=docs/a.json"], GRUPOS);
    expect(b).toMatchObject({ tipo: "comando", opciones: { archivo: "docs/a.json" }, json: false });
  });

  it("trata 'aplicar' como acción implícita: el documento es el primer posicional", () => {
    const a = analizarArgumentos(["aplicar", "docs/config.json", "--ejecutar"], GRUPOS);
    expect(a).toMatchObject({ tipo: "comando", grupo: "aplicar", accion: "aplicar", posicionales: ["docs/config.json"], opciones: { ejecutar: true } });
  });

  it("devuelve ayuda general sin argumentos o con --ayuda global, marcada como explícita solo si se pidió", () => {
    expect(analizarArgumentos([], GRUPOS)).toEqual({ tipo: "ayuda", grupo: null, accion: null, explicita: false });
    expect(analizarArgumentos(["--ayuda"], GRUPOS)).toEqual({ tipo: "ayuda", grupo: null, accion: null, explicita: true });
  });

  it("devuelve ayuda de grupo y de acción", () => {
    expect(analizarArgumentos(["flujos", "--ayuda"], GRUPOS)).toEqual({ tipo: "ayuda", grupo: "flujos", accion: null, explicita: true });
    expect(analizarArgumentos(["flujos", "publicar", "-h"], GRUPOS)).toEqual({ tipo: "ayuda", grupo: "flujos", accion: "publicar", explicita: true });
  });

  it("rechaza grupos y acciones desconocidos", () => {
    expect(analizarArgumentos(["inventado", "listar"], GRUPOS)).toMatchObject({ tipo: "error" });
    expect(analizarArgumentos(["flujos", "inventado"], GRUPOS)).toMatchObject({ tipo: "error" });
  });

  it("rechaza un número incorrecto de posicionales, sin repetir valores", () => {
    const r = analizarArgumentos(["proveedores", "probar"], GRUPOS);
    expect(r).toMatchObject({ tipo: "error" });
    expect((r as { mensaje: string }).mensaje).toContain("espera <id>");
  });

  it("rechaza opciones que la acción no admite sin citar su valor", () => {
    const r = analizarArgumentos(["agentes", "listar", "--clave=SECRETO-NO-IMPRIMIR"], GRUPOS);
    expect(r).toEqual({ tipo: "error", mensaje: "Opción no reconocida: --clave" });
    expect(JSON.stringify(r)).not.toContain("SECRETO-NO-IMPRIMIR");
  });

  it("rechaza una opción de valor sin valor y una bandera con valor", () => {
    expect(analizarArgumentos(["agentes", "publicar", "--archivo"], GRUPOS)).toEqual({
      tipo: "error",
      mensaje: "Falta el valor de --archivo",
    });
    expect(analizarArgumentos(["aplicar", "d.json", "--ejecutar=si"], GRUPOS)).toEqual({
      tipo: "error",
      mensaje: "La opción --ejecutar no lleva valor",
    });
  });

  it("no acepta --json con valor", () => {
    expect(analizarArgumentos(["agentes", "listar", "--json=1"], GRUPOS)).toEqual({
      tipo: "error",
      mensaje: "La opción --json no lleva valor.",
    });
  });
});

describe("traducirError: códigos de salida", () => {
  it("CliError conserva su código de salida", () => {
    expect(traducirError(new CliError("USO", "x", EXIT.USO)).salida).toBe(2);
  });

  it("APLICACION_FALLIDA es infraestructura (4) y lleva el elemento que falló", () => {
    const e = new AgentesAdminError("APLICACION_FALLIDA", "Falló agente redactor; se ha revertido todo", [
      { codigo: "APLICACION_FALLIDA", mensaje: "agente redactor: disco lleno en 10.0.0.5" },
    ]);
    const t = traducirError(e, ["10.0.0.5"]);
    expect(t.salida).toBe(EXIT.INFRAESTRUCTURA);
    expect(t.codigo).toBe("APLICACION_FALLIDA");
    expect(t.problemas).toEqual([{ codigo: "APLICACION_FALLIDA", mensaje: "agente redactor: disco lleno en [oculto]" }]);
  });

  it("AgentesAdminError con lista de problemas es validación (3) y lleva los problemas", () => {
    const e = new AgentesAdminError("FLUJO_INVALIDO", "El flujo no es válido (y 1 más)", [
      { codigo: "FLUJO_INVALIDO", mensaje: "ciclo" },
      { codigo: "FLUJO_INVALIDO", mensaje: "otro" },
    ]);
    const t = traducirError(e);
    expect(t.salida).toBe(EXIT.VALIDACION);
    expect(t.codigo).toBe("FLUJO_INVALIDO");
    expect(t.problemas).toEqual([
      { codigo: "FLUJO_INVALIDO", mensaje: "ciclo" },
      { codigo: "FLUJO_INVALIDO", mensaje: "otro" },
    ]);
  });

  it("'no encontrado' sin lista de problemas es 5, también para herramientas inexistentes", () => {
    expect(traducirError(new AgentesAdminError("AGENTE_NO_ENCONTRADO", "x")).salida).toBe(5);
    expect(traducirError(new AgentesAdminError("FUENTE_NO_ENCONTRADA", "x")).salida).toBe(5);
    expect(traducirError(new AgentesAdminError("HERRAMIENTA_INEXISTENTE", "x")).salida).toBe(5);
  });

  it("la misma familia con lista de problemas (publicar un agente con una herramienta inexistente) es validación (3)", () => {
    const e = new AgentesAdminError("HERRAMIENTA_INEXISTENTE", "x", [{ codigo: "HERRAMIENTA_INEXISTENTE", mensaje: "no existe" }]);
    expect(traducirError(e).salida).toBe(3);
  });

  it("HERRAMIENTA_NO_SOLO_LECTURA y FUENTE_INVALIDA son validación (3)", () => {
    expect(traducirError(new AgentesAdminError("HERRAMIENTA_NO_SOLO_LECTURA", "x")).salida).toBe(3);
    expect(traducirError(new AgentesAdminError("FUENTE_INVALIDA", "x")).salida).toBe(3);
  });

  it("el fallo de descubrimiento MCP es infraestructura (4)", () => {
    expect(traducirError(new AgentesAdminError("FUENTE_DESCUBRIMIENTO_FALLIDO", "x")).salida).toBe(4);
  });

  it("cualquier error no previsto (base de datos, red) es infraestructura (4) y oculta los valores sensibles", () => {
    const t = traducirError(new Error("connect ECONNREFUSED postgres://usuario:CLAVE-REAL@host:5432/db"), [
      "postgres://usuario:CLAVE-REAL@host:5432/db",
    ]);
    expect(t.salida).toBe(EXIT.INFRAESTRUCTURA);
    expect(t.mensaje).not.toContain("CLAVE-REAL");
    expect(t.mensaje).toContain("[oculto]");
  });
});

describe("ocultarValores", () => {
  it("sustituye valores de al menos 4 caracteres e ignora los vacíos o cortos", () => {
    expect(ocultarValores("a SECRETO b", ["SECRETO"])).toBe("a [oculto] b");
    expect(ocultarValores("ab cd", ["ab", ""])).toBe("ab cd");
  });
});

describe("formato de salida", () => {
  const resultado = {
    salida: 0 as const,
    lineas: ["texto uno", "texto dos"],
    objetos: [{ tipo: "agente", slug: "x" }, { tipo: "agente", slug: "y" }],
  };

  it("en texto imprime las líneas tal cual", () => {
    const c = escritorDeCaptura();
    escribirResultado(resultado, false, c.escritor);
    expect(c.out).toEqual(["texto uno", "texto dos"]);
  });

  it("en JSON imprime un objeto por resultado, una línea cada uno, con ok: true", () => {
    const c = escritorDeCaptura();
    escribirResultado(resultado, true, c.escritor);
    expect(c.out.map((l) => JSON.parse(l))).toEqual([
      { ok: true, tipo: "agente", slug: "x" },
      { ok: true, tipo: "agente", slug: "y" },
    ]);
  });

  it("en texto los errores van a la salida de error con sus problemas", () => {
    const c = escritorDeCaptura();
    escribirError({ salida: 3, codigo: "FLUJO_INVALIDO", mensaje: "no válido", problemas: [{ codigo: "CYCLE", mensaje: "ciclo a→b" }] }, false, c.escritor);
    expect(c.err).toEqual(["Error FLUJO_INVALIDO: no válido", "  - CYCLE: ciclo a→b"]);
    expect(c.out).toEqual([]);
  });

  it("en JSON el error va a la salida estándar como objeto con ok: false y el código de salida", () => {
    const c = escritorDeCaptura();
    escribirError({ salida: 5, codigo: "AGENTE_NO_ENCONTRADO", mensaje: "no existe", problemas: [] }, true, c.escritor, "agentes", "ver");
    expect(c.out.map((l) => JSON.parse(l))).toEqual([
      { ok: false, grupo: "agentes", accion: "ver", codigo: "AGENTE_NO_ENCONTRADO", mensaje: "no existe", problemas: [], salida: 5 },
    ]);
  });
});
