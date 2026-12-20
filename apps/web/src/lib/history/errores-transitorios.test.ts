import { describe, expect, it } from "vitest";
import { openDatabase, organizations } from "@agency/db";
import { esErrorTransitorio } from "./errores-transitorios";

/** Error con código, como los que lanzan Node y el driver de PostgreSQL. */
function conCodigo(codigo: string): Error {
  return Object.assign(new Error(`fallo ${codigo}`), { code: codigo });
}

describe("esErrorTransitorio: lista explícita de fallos de red y de base no disponible (D102)", () => {
  it.each(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE", "EAI_AGAIN"])("la red (%s) es transitoria", (codigo) => {
    expect(esErrorTransitorio(conCodigo(codigo))).toBe(true);
  });

  it.each(["57P01", "57P02", "57P03", "08000", "08006", "08P01"])(
    "la base no disponible o la conexión de PostgreSQL (%s) es transitoria",
    (codigo) => {
      expect(esErrorTransitorio(conCodigo(codigo))).toBe(true);
    },
  );

  // Una prueba por código: son reintentables. Un choque o bloqueo pasajero no debe agotar los intentos del elemento.
  it.each([
    ["40001", "serialization_failure"],
    ["40P01", "deadlock_detected"],
    ["55P03", "lock_not_available"],
    ["53300", "too_many_connections"],
    ["57014", "query_canceled"],
  ])("PostgreSQL %s (%s) es transitorio", (codigo) => {
    expect(esErrorTransitorio(conCodigo(codigo))).toBe(true);
  });

  it("busca el código también en la causa, donde el ORM envuelve el error de PostgreSQL", () => {
    expect(esErrorTransitorio(Object.assign(new Error("Failed query"), { cause: conCodigo("08006") }))).toBe(true);
  });

  it("un código reintentable envuelto solo en la causa (40001, sin código en el primer nivel) es transitorio", () => {
    expect(esErrorTransitorio(Object.assign(new Error("Failed query"), { cause: conCodigo("40001") }))).toBe(true);
  });

  it.each(["23505", "23502", "42601"])("un error de datos o de consulta (%s) no es transitorio", (codigo) => {
    expect(esErrorTransitorio(conCodigo(codigo))).toBe(false);
  });

  it("lo desconocido no es transitorio: sin código, código fuera de la lista o un valor que no es un error", () => {
    expect(esErrorTransitorio(new TypeError("mensaje que siempre falla"))).toBe(false);
    expect(esErrorTransitorio(conCodigo("ENOSPC"))).toBe(false);
    expect(esErrorTransitorio(undefined)).toBe(false);
    expect(esErrorTransitorio("ECONNREFUSED")).toBe(false);
  });
});

// Comprobación con la instancia real de PGlite: qué error lanza una consulta después de cerrar la base.
describe("PGlite cerrado (instancia real): qué lanza una consulta tras cerrar la base", () => {
  it("la consulta del ORM falla con un error y una causa sin código: el clasificador no la reconoce por su texto", async () => {
    const client = await openDatabase();
    await client.close();

    const error = await client.db
      .select()
      .from(organizations)
      .limit(1)
      .then(
        () => undefined,
        (e: unknown) => e,
      );

    expect(error).toBeInstanceOf(Error);
    expect((error as { code?: unknown }).code).toBeUndefined();
    // La causa es el error de PGlite: tampoco tiene código. Solo se distingue por su texto, que no se usa.
    const causa = (error as { cause?: unknown }).cause;
    expect(causa).toBeInstanceOf(Error);
    expect((causa as { code?: unknown }).code).toBeUndefined();
    expect(esErrorTransitorio(error)).toBe(false);
  });

  it("la consulta en crudo falla con 'PGlite is closed', sin código: tampoco se reconoce", async () => {
    const client = await openDatabase();
    await client.close();

    const error = await client.pg.query("select 1").then(
      () => undefined,
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(Error);
    expect((error as { code?: unknown }).code).toBeUndefined();
    expect(esErrorTransitorio(error)).toBe(false);
  });
});
