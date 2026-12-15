/*
 * Gestión de proveedores por CLI contra Postgres real. La CLI se ejecuta como proceso (tsx
 * scripts/agentes.ts) sobre una base temporal propia, creada y borrada por esta prueba. El proveedor
 * es un servidor HTTP en 127.0.0.1 que solo acepta la clave guardada: no hay red externa.
 * Sin DATABASE_URL, la prueba se omite.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { AddressInfo } from "node:net";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createPgTestDatabase, describePg, type PgTestDatabase } from "../../../packages/db/test/pg-helpers";
import { InstanceRepository } from "../../../packages/db/src/instance-repo";
import { createLiveContainer, type LiveContainer } from "../../../packages/db/src/live-container";
import { parseMasterKey } from "../../../packages/db/src/secrets-crypto";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const TSX = path.join(REPO_ROOT, "node_modules/.bin/tsx");
const CLI = path.join(REPO_ROOT, "scripts/agentes.ts");

const CLAVE_VALIDA = "CLAVE-FICTICIA-PG-VALIDA-0001";
const CLAVE_RECHAZADA = "CLAVE-FICTICIA-PG-RECHAZADA-0002";

interface Salida {
  codigo: number;
  out: string;
  err: string;
}

function cli(args: string[], entorno: Record<string, string>): Promise<Salida> {
  return new Promise((resolver, rechazar) => {
    const hijo = spawn(TSX, [CLI, ...args], { cwd: REPO_ROOT, env: { ...process.env, ...entorno } });
    let out = "";
    let err = "";
    hijo.stdout.on("data", (d: Buffer) => (out += d.toString("utf8")));
    hijo.stderr.on("data", (d: Buffer) => (err += d.toString("utf8")));
    hijo.on("error", rechazar);
    hijo.on("close", (codigo) => resolver({ codigo: codigo ?? -1, out, err }));
  });
}

function objetos(salida: Salida): Array<Record<string, unknown>> {
  return salida.out
    .split("\n")
    .filter((l) => l.trim().startsWith("{"))
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

/** Servidor compatible con OpenAI en localhost: acepta solo la clave válida. */
function arrancarProveedorLocal(): Promise<{ url: string; cerrar: () => Promise<void> }> {
  const servidor: Server = createServer((req, res) => {
    const autorizado = req.headers.authorization === `Bearer ${CLAVE_VALIDA}`;
    if (!autorizado) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "clave rechazada (prueba)" } }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    if (req.url?.endsWith("/models")) res.end(JSON.stringify({ data: [{ id: "modelo-local" }] }));
    else res.end(JSON.stringify({ id: "cmpl-1", choices: [{ message: { role: "assistant", content: "ok" } }] }));
  });
  return new Promise((resolver) => {
    servidor.listen(0, "127.0.0.1", () => {
      const { port } = servidor.address() as AddressInfo;
      resolver({
        url: `http://127.0.0.1:${port}/v1`,
        cerrar: () => new Promise<void>((ok) => servidor.close(() => ok())),
      });
    });
  });
}

describePg("pnpm agentes proveedores agregar/editar/quitar/probar contra Postgres real", () => {
  let pgt: PgTestDatabase;
  let contenedor: LiveContainer;
  let proveedor: { url: string; cerrar: () => Promise<void> };
  let entorno: Record<string, string>;
  let organizationId: string;
  let membershipId: string;
  const salidas: string[] = [];

  beforeAll(async () => {
    pgt = await createPgTestDatabase();
    const instancia = new InstanceRepository(pgt.client.db);
    await instancia.ensureInstallation(1);
    const propietario = await instancia.createOwner({
      organizationName: "Organización de prueba proveedores",
      timezone: "Europe/Madrid",
      email: `proveedores-${randomUUID()}@prueba.invalid`,
      name: "Operador de prueba",
      passwordHash: "hash-de-prueba-no-real",
    });
    membershipId = propietario.membershipId;
    const masterKey = randomBytes(32).toString("base64");
    entorno = { DATABASE_URL: pgt.url, ENCRYPTION_MASTER_KEY: masterKey };

    contenedor = await createLiveContainer({ databaseUrl: pgt.url, masterKey: parseMasterKey(masterKey) });
    const owner = await contenedor.instance.ownerContext();
    if (!owner) throw new Error("la instancia de prueba no tiene propietario");
    organizationId = owner.organizationId;

    proveedor = await arrancarProveedorLocal();
  }, 120_000);

  afterAll(async () => {
    await proveedor?.cerrar();
    await contenedor?.close();
    await pgt?.dispose();
  });

  /** Guarda un secreto como lo haría `pnpm secrets:set`, por el puerto de administración. */
  async function guardarSecreto(nombre: string, valor: string): Promise<void> {
    await contenedor.secretsAdmin!.put({ organizationId, name: nombre }, valor, { membershipId });
  }

  /** Ejecuta la CLI y guarda su salida para comprobar después que ninguna clave se imprime. */
  async function cliRegistrada(args: string[]): Promise<Salida> {
    const r = await cli(args, entorno);
    salidas.push(r.out, r.err);
    return r;
  }

  it("agregar sin secreto no escribe nada y pide --secreto con un nombre del catálogo (código 3)", async () => {
    const r = await cliRegistrada(["proveedores", "agregar", "--preset", "personalizado", "--id", "local-pg", "--nombre", "Local PG", "--base-url", proveedor.url, "--json"]);
    expect(r.codigo).toBe(3);
    expect(r.out).not.toContain("pnpm secrets:set");
    expect(r.out).toContain("--secreto");
    expect(r.out).toContain("ai.personalizado.api_key");
    const listado = await cliRegistrada(["proveedores", "listar", "--json"]);
    expect(objetos(listado).map((o) => o.id)).not.toContain("local-pg");
  }, 60_000);

  it("agregar con el secreto ya guardado crea la conexión; repetir el id sin --reemplazar falla", async () => {
    await guardarSecreto("ai.local-pg.api_key", CLAVE_VALIDA);
    const alta = await cliRegistrada(["proveedores", "agregar", "--preset", "personalizado", "--id", "local-pg", "--nombre", "Local PG", "--base-url", proveedor.url, "--json"]);
    expect(alta.codigo).toBe(0);
    expect(objetos(alta)[0]).toMatchObject({ accion: "agregada", id: "local-pg", secreto: "ai.local-pg.api_key", baseUrl: proveedor.url });

    const repetido = await cliRegistrada(["proveedores", "agregar", "--preset", "personalizado", "--id", "local-pg", "--nombre", "Otra", "--base-url", proveedor.url]);
    expect(repetido.codigo).toBe(3);
    expect(repetido.err).toContain("--reemplazar");
  }, 60_000);

  it("probar usa la clave guardada: con ella responde; con una clave rechazada sale con 4 sin imprimirla", async () => {
    const ok = await cliRegistrada(["proveedores", "probar", "local-pg"]);
    expect(ok.codigo).toBe(0);

    await guardarSecreto("ai.local-mala.api_key", CLAVE_RECHAZADA);
    const alta = await cliRegistrada(["proveedores", "agregar", "--preset", "personalizado", "--id", "local-mala", "--nombre", "Mala", "--base-url", proveedor.url]);
    expect(alta.codigo).toBe(0);
    const mala = await cliRegistrada(["proveedores", "probar", "local-mala"]);
    expect(mala.codigo).toBe(4);
    expect(mala.err).toContain("El proveedor rechazó la clave.");
    expect(mala.err + mala.out).not.toContain(CLAVE_RECHAZADA);
  }, 90_000);

  it("editar cambia solo lo indicado; --activa true la pone como conexión activa", async () => {
    const nombre = await cliRegistrada(["proveedores", "editar", "local-pg", "--nombre", "Local PG principal", "--json"]);
    expect(nombre.codigo).toBe(0);
    const activa = await cliRegistrada(["proveedores", "editar", "local-pg", "--activa", "true", "--json"]);
    expect(activa.codigo).toBe(0);
    const listado = objetos(await cliRegistrada(["proveedores", "listar", "--json"]));
    expect(listado.find((o) => o.id === "local-pg")).toMatchObject({ nombre: "Local PG principal", baseUrl: proveedor.url, activa: true });
  }, 60_000);

  it("quitar sin --confirmar no hace nada; con --confirmar quita la conexión y conserva el secreto", async () => {
    const sinConfirmar = await cliRegistrada(["proveedores", "quitar", "local-pg"]);
    expect(sinConfirmar.codigo).toBe(2);
    expect(objetos(await cliRegistrada(["proveedores", "listar", "--json"])).map((o) => o.id)).toContain("local-pg");

    const quitar = await cliRegistrada(["proveedores", "quitar", "local-pg", "--confirmar", "--json"]);
    expect(quitar.codigo).toBe(0);
    expect(objetos(await cliRegistrada(["proveedores", "listar", "--json"])).map((o) => o.id)).not.toContain("local-pg");
    expect(await contenedor.secretsAdmin!.meta({ organizationId, name: "ai.local-pg.api_key" })).not.toBeNull();
  }, 60_000);

  it("ninguna salida contiene una clave, en ninguna acción", () => {
    const todo = salidas.join("\n");
    expect(todo).not.toContain(CLAVE_VALIDA);
    expect(todo).not.toContain(CLAVE_RECHAZADA);
    expect(todo).not.toContain(entorno.ENCRYPTION_MASTER_KEY as string);
  });
});
