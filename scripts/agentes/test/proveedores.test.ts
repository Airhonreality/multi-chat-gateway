/*
 * Gestión de proveedores por CLI (agregar, editar, quitar) con dependencias falsas. La lógica de
 * ajustes es la real (service.ts) sobre una instancia en memoria. Sin red ni base de datos.
 */
import { describe, expect, it } from "vitest";
import { ejecutarCli } from "../ejecutar";
import { EXIT } from "../cli";
import { parseSecretsSetArgs } from "../../../apps/web/src/lib/secrets/cli";
import { SECRET_NAMES } from "../../../apps/web/src/lib/secrets/catalog";
import { dependenciasFalsas, escritorDeCaptura, proveedoresFalsos } from "./fakes";

const CLAVE_FICTICIA = "SK-FICTICIA-NO-IMPRIMIR-0123456789";

function correr(argv: string[], proveedores = proveedoresFalsos()) {
  const cap = escritorDeCaptura();
  const deps = dependenciasFalsas({ proveedores });
  return ejecutarCli(argv, {
    entorno: { DATABASE_URL: "postgres://usuario:clave@host/db", ENCRYPTION_MASTER_KEY: CLAVE_FICTICIA },
    abrir: async () => ({ deps, cerrar: async () => undefined }),
    escritor: cap.escritor,
  }).then((codigo) => ({ codigo, cap, proveedores }));
}

const AGREGAR_OPENROUTER = ["proveedores", "agregar", "--preset", "openrouter", "--id", "openrouter2", "--nombre", "OpenRouter dos"];

describe("proveedores agregar", () => {
  it("crea la conexión con el preset fijo y el secreto por defecto ai.<id>.api_key", async () => {
    const proveedores = proveedoresFalsos({ secretos: ["ai.openrouter2.api_key"] });
    const r = await correr([...AGREGAR_OPENROUTER, "--json"], proveedores);
    expect(r.codigo).toBe(EXIT.OK);
    expect(JSON.parse(r.cap.out[0] as string)).toMatchObject({
      ok: true,
      tipo: "proveedor",
      accion: "agregada",
      id: "openrouter2",
      preset: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      secreto: "ai.openrouter2.api_key",
    });
    expect((await proveedores.conexiones()).map((c) => c.id)).toEqual(["openrouter", "openrouter2"]);
  });

  it("si el id propio no tiene secreto en el catálogo no sugiere secrets:set y pide --secreto (código 3)", async () => {
    const proveedores = proveedoresFalsos();
    const r = await correr([...AGREGAR_OPENROUTER], proveedores);
    expect(r.codigo).toBe(EXIT.VALIDACION);
    const texto = r.cap.err.join("\n");
    expect(texto).not.toContain("pnpm secrets:set");
    expect(texto).toContain("--secreto");
    expect((await proveedores.conexiones()).map((c) => c.id)).toEqual(["openrouter"]);
  });

  it("con --preset deepseek, el comando que sugiere secrets:set existe en el catálogo y se puede ejecutar", async () => {
    const proveedores = proveedoresFalsos();
    const r = await correr(["proveedores", "agregar", "--preset", "deepseek", "--id", "deepseek", "--nombre", "DeepSeek"], proveedores);
    expect(r.codigo).toBe(EXIT.VALIDACION);
    const sugerido = /pnpm secrets:set (\S+)/.exec(r.cap.err.join("\n"))?.[1];
    expect(sugerido).toBe("ai.deepseek.api_key");
    expect(SECRET_NAMES).toContain(sugerido);
    expect(parseSecretsSetArgs([sugerido as string])).toEqual({ kind: "run", name: "ai.deepseek.api_key", fromStdin: false });
  });

  it("con el secreto guardado, agrega la conexión de DeepSeek con su URL base fija", async () => {
    const proveedores = proveedoresFalsos({ secretos: ["ai.deepseek.api_key"] });
    const r = await correr(["proveedores", "agregar", "--preset", "deepseek", "--id", "deepseek", "--nombre", "DeepSeek", "--json"], proveedores);
    expect(r.codigo).toBe(EXIT.OK);
    expect(JSON.parse(r.cap.out[0] as string)).toMatchObject({ accion: "agregada", id: "deepseek", preset: "deepseek", baseUrl: "https://api.deepseek.com", secreto: "ai.deepseek.api_key" });
  });

  it("el secreto de otro nombre se indica con --secreto", async () => {
    const proveedores = proveedoresFalsos({ secretos: ["ai.local.api_key"] });
    const r = await correr(
      ["proveedores", "agregar", "--preset", "personalizado", "--id", "local", "--nombre", "Local", "--base-url", "http://localhost:11434/v1", "--secreto", "ai.local.api_key"],
      proveedores,
    );
    expect(r.codigo).toBe(EXIT.OK);
  });

  it("no sobrescribe un id existente sin --reemplazar; con --reemplazar sustituye la conexión", async () => {
    const proveedores = proveedoresFalsos({ secretos: ["ai.openrouter.api_key"] });
    const sinReemplazo = await correr(["proveedores", "agregar", "--preset", "openrouter", "--id", "openrouter", "--nombre", "Otro"], proveedores);
    expect(sinReemplazo.codigo).toBe(EXIT.VALIDACION);
    expect(sinReemplazo.cap.err.join("\n")).toContain("--reemplazar");
    expect((await proveedores.conexiones())[0]?.name).toBe("OpenRouter");

    const conReemplazo = await correr(
      ["proveedores", "agregar", "--preset", "openrouter", "--id", "openrouter", "--nombre", "Otro", "--reemplazar"],
      proveedores,
    );
    expect(conReemplazo.codigo).toBe(EXIT.OK);
    expect((await proveedores.conexiones())[0]?.name).toBe("Otro");
  });

  it("valida el id: solo identificador simple, sin puntos, mayúsculas ni espacios", async () => {
    for (const id of ["Mi Id", "a.b", "-x", "MAYUS", "con espacio", "x".repeat(41)]) {
      const r = await correr(["proveedores", "agregar", "--preset", "openrouter", "--id", id, "--nombre", "X"]);
      expect(r.codigo, id).toBe(EXIT.VALIDACION);
    }
    const valido = await correr(["proveedores", "agregar", "--preset", "openrouter", "--id", "mi-conexion_2", "--nombre", "X", "--secreto", "ai.mi-conexion_2.api_key"], proveedoresFalsos({ secretos: ["ai.mi-conexion_2.api_key"] }));
    expect(valido.codigo).toBe(EXIT.OK);
  });

  it("rechaza un preset desconocido (3) y un preset ausente (2)", async () => {
    const desconocido = await correr(["proveedores", "agregar", "--preset", "inventado", "--id", "x1", "--nombre", "X"]);
    expect(desconocido.codigo).toBe(EXIT.VALIDACION);
    expect(desconocido.cap.err.join("\n")).toContain("openrouter, deepseek, openai, personalizado");
    const ausente = await correr(["proveedores", "agregar", "--id", "x1", "--nombre", "X"]);
    expect(ausente.codigo).toBe(EXIT.USO);
  });

  it("el preset personalizado exige --base-url; los presets fijos no lo admiten", async () => {
    const sinUrl = await correr(["proveedores", "agregar", "--preset", "personalizado", "--id", "x1", "--nombre", "X"]);
    expect(sinUrl.codigo).toBe(EXIT.USO);
    const conUrlFija = await correr(["proveedores", "agregar", "--preset", "deepseek", "--id", "x1", "--nombre", "X", "--base-url", "https://otro.example.test"]);
    expect(conUrlFija.codigo).toBe(EXIT.VALIDACION);
  });

  it("rechaza URL base sin https (salvo localhost) o con credenciales", async () => {
    const http = await correr(["proveedores", "agregar", "--preset", "personalizado", "--id", "x1", "--nombre", "X", "--base-url", "http://ejemplo.test/v1"]);
    expect(http.codigo).toBe(EXIT.VALIDACION);
    const credenciales = await correr(["proveedores", "agregar", "--preset", "personalizado", "--id", "x1", "--nombre", "X", "--base-url", "https://u:p@ejemplo.test/v1"]);
    expect(credenciales.codigo).toBe(EXIT.VALIDACION);
  });

  it("no acepta un secreto que no sea ai.<algo>.api_key", async () => {
    const r = await correr(["proveedores", "agregar", "--preset", "openrouter", "--id", "x1", "--nombre", "X", "--secreto", "channel.cloud_api.access_token"]);
    expect(r.codigo).toBe(EXIT.VALIDACION);
  });

  it("nunca imprime un valor de clave, aunque venga mal colocado como argumento", async () => {
    const r = await correr(["proveedores", "agregar", "--preset", "openrouter", "--id", "x1", "--nombre", "X", `--clave=${CLAVE_FICTICIA}`]);
    expect(r.codigo).toBe(EXIT.USO);
    expect(r.cap.todo()).not.toContain(CLAVE_FICTICIA);
  });
});

describe("proveedores editar", () => {
  it("cambia solo el nombre indicado y deja la URL y el secreto", async () => {
    const proveedores = proveedoresFalsos();
    const r = await correr(["proveedores", "editar", "openrouter", "--nombre", "OpenRouter principal", "--json"], proveedores);
    expect(r.codigo).toBe(EXIT.OK);
    const [c] = await proveedores.conexiones();
    expect(c).toMatchObject({ name: "OpenRouter principal", baseUrl: "https://openrouter.ai/api/v1", secretName: "ai.openrouter.api_key" });
  });

  it("sin ningún cambio indicado es uso incorrecto (2)", async () => {
    const r = await correr(["proveedores", "editar", "openrouter"]);
    expect(r.codigo).toBe(EXIT.USO);
  });

  it("una conexión que no existe sale con 5", async () => {
    const r = await correr(["proveedores", "editar", "no-existe", "--nombre", "X"]);
    expect(r.codigo).toBe(EXIT.NO_ENCONTRADO);
  });

  it("--base-url solo se acepta en conexiones personalizadas", async () => {
    const proveedores = proveedoresFalsos({
      conexiones: [{ id: "local", name: "Local", preset: "personalizado", baseUrl: "http://localhost:1/v1", secretName: "ai.local.api_key", createdAt: "2026-12-15T00:00:00.000Z" }],
      activa: null,
      secretos: ["ai.local.api_key"],
    });
    const ok = await correr(["proveedores", "editar", "local", "--base-url", "http://127.0.0.1:8080/v1"], proveedores);
    expect(ok.codigo).toBe(EXIT.OK);
    expect((await proveedores.conexiones())[0]?.baseUrl).toBe("http://127.0.0.1:8080/v1");
    const fija = await correr(["proveedores", "editar", "openrouter", "--base-url", "https://otro.example.test"]);
    expect(fija.codigo).toBe(EXIT.VALIDACION);
  });

  it("--activa true la hace activa y vacía los modelos; --activa false la desactiva", async () => {
    const proveedores = proveedoresFalsos({ activa: null });
    expect((await correr(["proveedores", "editar", "openrouter", "--activa", "true"], proveedores)).codigo).toBe(EXIT.OK);
    expect((await proveedores.ajustes()).connectionId).toBe("openrouter");
    expect((await correr(["proveedores", "editar", "openrouter", "--activa", "false"], proveedores)).codigo).toBe(EXIT.OK);
    expect((await proveedores.ajustes()).connectionId).toBeNull();
  });

  it("--activa solo acepta true o false", async () => {
    const r = await correr(["proveedores", "editar", "openrouter", "--activa", "quizas"]);
    expect(r.codigo).toBe(EXIT.VALIDACION);
  });
});

describe("proveedores quitar", () => {
  it("sin --confirmar no hace nada y explica por qué (2)", async () => {
    const proveedores = proveedoresFalsos();
    const r = await correr(["proveedores", "quitar", "openrouter"], proveedores);
    expect(r.codigo).toBe(EXIT.USO);
    expect(r.cap.err.join("\n")).toContain("--confirmar");
    expect((await proveedores.conexiones()).map((c) => c.id)).toEqual(["openrouter"]);
  });

  it("con --confirmar quita la conexión, la desactiva del motor y no toca el secreto", async () => {
    const proveedores = proveedoresFalsos();
    const r = await correr(["proveedores", "quitar", "openrouter", "--confirmar", "--json"], proveedores);
    expect(r.codigo).toBe(EXIT.OK);
    expect(JSON.parse(r.cap.out[0] as string)).toMatchObject({ accion: "quitada", id: "openrouter", activa: false, secreto: "ai.openrouter.api_key" });
    expect(await proveedores.conexiones()).toEqual([]);
    expect((await proveedores.ajustes()).connectionId).toBeNull();
    expect(proveedores.secretos.has("ai.openrouter.api_key")).toBe(true);
  });

  it("una conexión que no existe sale con 5", async () => {
    const r = await correr(["proveedores", "quitar", "no-existe", "--confirmar"]);
    expect(r.codigo).toBe(EXIT.NO_ENCONTRADO);
  });
});

describe("salida de proveedores", () => {
  it("ninguna acción imprime el valor de una clave", async () => {
    const proveedores = proveedoresFalsos({ secretos: ["ai.openrouter2.api_key"] });
    const acciones: string[][] = [
      ["proveedores", "listar", "--json"],
      [...AGREGAR_OPENROUTER, "--json"],
      ["proveedores", "editar", "openrouter2", "--nombre", "Dos", "--json"],
      ["proveedores", "quitar", "openrouter2", "--confirmar", "--json"],
    ];
    for (const argv of acciones) {
      const r = await correr(argv, proveedores);
      expect(r.cap.todo()).not.toContain(CLAVE_FICTICIA);
    }
  });
});
