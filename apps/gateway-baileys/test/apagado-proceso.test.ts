import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, mkdirSync } from "node:fs";
import { Agent, get as httpGet, type ClientRequest } from "node:http";
import { homedir } from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

/*
 * Prueba de proceso real: el gateway de prueba (test/apagado-proceso.harness.ts) recibe SIGTERM con una conexión HTTP
 * en curso y un client.stop que lanza. Debe salir en menos de 10 s y dejar el checkpoint de la captura escrito.
 * No toca el gateway real: todo va a una carpeta temporal bajo ~/.cache/mcg-work.
 */
const GW = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HARNESS = path.join(GW, "test", "apagado-proceso.harness.ts");
const WORK = path.join(homedir(), ".cache", "mcg-work");
const PLAZO_SALIDA_MS = 10_000;

const hijos: ChildProcess[] = [];
const bases: string[] = [];
const agentes: Agent[] = [];
const peticiones: ClientRequest[] = [];

afterEach(() => {
  for (const hijo of hijos.splice(0)) {
    if (hijo.exitCode === null && hijo.signalCode === null) hijo.kill("SIGKILL");
  }
  for (const agente of agentes.splice(0)) agente.destroy();
  for (const peticion of peticiones.splice(0)) peticion.destroy();
  for (const base of bases.splice(0)) rmSync(base, { recursive: true, force: true });
});

const pausa = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function esperarHasta(condicion: () => boolean, ms: number): Promise<void> {
  const limite = Date.now() + ms;
  while (!condicion()) {
    if (Date.now() > limite) throw new Error("tiempo agotado esperando al proceso de prueba");
    await pausa(25);
  }
}

function lanzarGateway(base: string) {
  mkdirSync(base, { recursive: true });
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: homedir(),
    MCG_CAPTURE_DIR: path.join(base, "captures"),
    MCG_CAPTURE_COLD_DIR: path.join(base, "cold"),
  };
  const hijo = spawn(process.execPath, ["--import", "tsx", HARNESS], { cwd: GW, env, stdio: ["ignore", "pipe", "pipe"] });
  hijos.push(hijo);
  let stdout = "";
  hijo.stdout?.on("data", (datos: Buffer) => {
    stdout += datos.toString();
  });
  const salida = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
    hijo.on("exit", (code, signal) => resolve({ code, signal }));
  });
  return { hijo, salida, stdout: () => stdout };
}

function pedir(puerto: number, ruta: string, agente: Agent): Promise<void> {
  return new Promise((resolve, reject) => {
    const peticion = httpGet({ host: "127.0.0.1", port: puerto, path: ruta, agent: agente }, (respuesta) => {
      respuesta.resume();
      respuesta.on("end", () => resolve());
    });
    peticion.on("error", reject);
  });
}

/** Petición que el servidor no termina: queda en curso hasta que el servidor corte la conexión. */
function pedirSinTerminar(puerto: number, ruta: string): Promise<ClientRequest> {
  return new Promise((resolve, reject) => {
    const peticion = httpGet({ host: "127.0.0.1", port: puerto, path: ruta, agent: false }, (respuesta) => {
      respuesta.on("data", () => undefined);
      resolve(peticion);
    });
    peticion.on("error", reject);
    peticiones.push(peticion);
  });
}

describe("apagado del gateway con conexiones HTTP abiertas", () => {
  it(
    "con una conexión keep-alive y otra en curso, y client.stop que lanza, sale en menos de 10 s y deja el checkpoint de la captura",
    async () => {
      const base = mkdtempSync(path.join(WORK, "apagado-"));
      bases.push(base);
      const gateway = lanzarGateway(base);
      await esperarHasta(() => /LISTO \d+/.test(gateway.stdout()), 30_000);
      const puerto = Number(/LISTO (\d+)/.exec(gateway.stdout())?.[1]);

      const agente = new Agent({ keepAlive: true });
      agentes.push(agente);
      await pedir(puerto, "/", agente);
      await pedirSinTerminar(puerto, "/colgado");

      const inicio = Date.now();
      gateway.hijo.kill("SIGTERM");
      const salida = await Promise.race([gateway.salida, pausa(PLAZO_SALIDA_MS).then(() => null)]);
      const tardo = Date.now() - inicio;

      expect(salida, `no salió en ${PLAZO_SALIDA_MS} ms. stdout:\n${gateway.stdout()}`).not.toBeNull();
      expect(salida?.code).toBe(0);
      expect(tardo).toBeLessThan(PLAZO_SALIDA_MS);
      // El fallo de client.stop queda registrado y no impidió lo siguiente.
      expect(gateway.stdout()).toContain('"paso":"cliente"');

      const [nombre] = readdirSync(path.join(base, "captures"));
      expect(nombre).toBeDefined();
      const local = readFileSync(path.join(base, "captures", nombre!, "eventos.jsonl"));
      const cold = path.join(base, "cold", `${nombre}.checkpoints`);
      expect(existsSync(path.join(cold, "0001.json"))).toBe(true);
      const meta = JSON.parse(readFileSync(path.join(cold, "0001.json"), "utf8")) as {
        toSeq: number;
        records: number;
        segmentSha256: string;
      };
      expect(meta).toMatchObject({ toSeq: 3, records: 3 });
      expect(meta.segmentSha256).toBe(createHash("sha256").update(local).digest("hex"));
    },
    60_000,
  );
});
