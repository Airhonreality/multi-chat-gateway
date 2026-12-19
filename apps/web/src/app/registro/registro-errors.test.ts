import { describe, expect, it } from "vitest";
import { erroresPorCampo, leerErroresDeRespuesta } from "./registro-errors";

describe("erroresPorCampo", () => {
  it("asocia cada incidencia a su campo y no concatena mensajes", () => {
    const errores = erroresPorCampo([
      { path: ["email"], message: "Escribe un correo válido." },
      { path: ["password"], message: "La contraseña debe tener al menos 12 caracteres." },
    ]);
    expect(errores).toEqual({
      email: "Escribe un correo válido.",
      password: "La contraseña debe tener al menos 12 caracteres.",
    });
  });

  it("si un campo tiene varias incidencias, se queda la primera", () => {
    const errores = erroresPorCampo([
      { path: ["name"], message: "primero" },
      { path: ["name"], message: "segundo" },
    ]);
    expect(errores.name).toBe("primero");
  });

  it("ignora incidencias sin campo conocido", () => {
    expect(erroresPorCampo([{ path: [], message: "general" }, { path: ["otro"], message: "x" }])).toEqual({});
  });
});

describe("leerErroresDeRespuesta", () => {
  it("lee solo los campos conocidos con texto", () => {
    expect(
      leerErroresDeRespuesta({
        error: "Revisa los campos marcados antes de continuar.",
        fieldErrors: { email: "Escribe un correo válido.", secreto: "x", name: "   " },
      }),
    ).toEqual({ email: "Escribe un correo válido." });
  });

  it("sin fieldErrors o con cuerpo no válido devuelve vacío", () => {
    expect(leerErroresDeRespuesta({ error: "No se pudo crear la cuenta." })).toEqual({});
    expect(leerErroresDeRespuesta(null)).toEqual({});
    expect(leerErroresDeRespuesta({ fieldErrors: "texto" })).toEqual({});
  });
});
