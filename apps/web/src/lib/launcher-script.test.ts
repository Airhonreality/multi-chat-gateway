import { spawn, spawnSync, type ChildProcess, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/* Examen QA, sección 1 (lanzador). Ejecuta el script real scripts/launcher/multichatgateway.sh con:
   - HOME, MCG_ROOT, MCG_STATE_DIR y MCG_DATA_DIR en carpetas temporales (nunca tu .env.local ni tu base);
   - un `pnpm` simulado en $HOME/.local/bin que hace de la base (estado y cierre de una instalación a medias).
   El lanzador no pide correo ni contraseña: el primer usuario se crea en el navegador (/registro).
   - procesos de prueba que se paran solo por su PID. Nunca se usa pkill ni se toca el puerto 3000.
   Usa un puerto libre que elige el sistema (MCG_APP_PORT), no el 50298 de tu app: así las pruebas no
   dependen de que tu propia instancia del lanzador esté apagada. */

const SCRIPT = fileURLToPath(new URL("../../../../scripts/launcher/multichatgateway.sh", import.meta.url));

/** Puerto libre elegido por el sistema operativo: se reserva y se suelta antes de usarlo. */
async function puertoDisponible(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

/** Puerto del lanzador de esta prueba: se elige justo antes de cada prueba, no al cargar el módulo (evita la carrera). */
let APP_PORT = 0;
/** Procesos de prueba creados en la prueba en curso: se paran en afterEach aunque la prueba falle. */
const procesosCreados: ChildProcess[] = [];
const CORREO = "ana@dominio.es";
const CLAVE = "clave-valida-123";

const STUB_PNPM = `#!/usr/bin/env bash
# Simulacro de pnpm para el examen del lanzador. Solo responde a las llamadas que hace el lanzador.
case "$*" in
  *db:migrate*) exit 0 ;;
  *"launcher-bootstrap.ts status"*) cat "$MCG_TEST_DIR/estado"; exit 0 ;;
  *"launcher-bootstrap.ts owner"*) printf 'owner\\n' >> "$MCG_TEST_DIR/llamadas-pnpm"; exit 4 ;;
  *"launcher-bootstrap.ts finish"*) printf 'finish\\n' >> "$MCG_TEST_DIR/llamadas-pnpm"; echo completed > "$MCG_TEST_DIR/estado"; exit 0 ;;
esac
exit 0
`;

interface Sandbox {
  dir: string;
  home: string;
  root: string;
  state: string;
  data: string;
  testDir: string;
}

let sandbox: Sandbox;

function makeSandbox(estado: "pending" | "owner_created" | "completed" = "pending"): Sandbox {
  const dir = mkdtempSync(join(tmpdir(), "mcg-lanzador-"));
  const home = join(dir, "home");
  const root = join(dir, "root");
  const testDir = join(dir, "test");
  const bin = join(home, ".local", "bin");
  for (const p of [bin, join(root, "node_modules"), join(root, "apps", "web", "node_modules"), testDir]) {
    mkdirSync(p, { recursive: true });
  }
  writeFileSync(join(bin, "pnpm"), STUB_PNPM, { mode: 0o755 });
  writeFileSync(join(testDir, "estado"), `${estado}\n`);
  return { dir, home, root, state: join(dir, "state"), data: join(dir, "data"), testDir };
}

/** Entorno del lanzador: todo apunta a carpetas temporales. Nada de tu HOME ni de tu repositorio. */
function entorno(extra: Record<string, string> = {}): typeof process.env {
  return {
    NODE_ENV: "test",
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: sandbox.home,
    MCG_ROOT: sandbox.root,
    MCG_STATE_DIR: sandbox.state,
    MCG_DATA_DIR: sandbox.data,
    MCG_TEST_DIR: sandbox.testDir,
    MCG_NO_BROWSER: "1",
    MCG_NO_WAIT: "1",
    MCG_APP_PORT: String(APP_PORT),
    ...extra,
  } as typeof process.env;
}

function runLauncher(args: string[], opts: { stdin?: string; stopAfter?: string } = {}) {
  return spawnSync("bash", [SCRIPT, ...args], {
    encoding: "utf8",
    input: opts.stdin ?? "",
    timeout: 60_000,
    env: entorno(opts.stopAfter ? { MCG_STOP_AFTER: opts.stopAfter } : {}),
  });
}

/** Igual que runLauncher, pero asíncrono: deja que Node recoja a los procesos hijos (no quedan zombis). */
function runLauncherAsync(args: string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child: ChildProcessWithoutNullStreams = spawn("bash", [SCRIPT, ...args], { env: entorno() });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += String(d)));
    child.stderr.on("data", (d) => (stderr += String(d)));
    child.once("error", reject);
    child.stdin.end();
    child.once("close", (status) => resolve({ status, stdout, stderr }));
  });
}

function leerLineas(path: string): string[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter((l) => l !== "");
}

function leerEnv(): string {
  return readFileSync(join(sandbox.root, "apps", "web", ".env.local"), "utf8");
}

function valorEnv(clave: string): string {
  const linea = leerEnv().split("\n").find((l) => l.startsWith(`${clave}=`));
  return linea ? linea.slice(clave.length + 1) : "";
}

/** Servidor HTTP propio en el puerto del lanzador. Lo cerramos siempre al terminar la prueba. */
function servirEnPuerto(): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("otra cosa");
    });
    server.once("error", reject);
    server.listen(APP_PORT, "127.0.0.1", () => resolve(server));
  });
}

function cerrar(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

/** Proceso de prueba que es líder de su propio grupo (como lo deja el lanzador con setsid). */
function procesoDePrueba(): ChildProcess {
  const proceso = spawn("sleep", ["120"], { detached: true, stdio: "ignore" });
  procesosCreados.push(proceso);
  return proceso;
}

function vivo(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function esperarParada(pid: number, ms = 5000): Promise<boolean> {
  const fin = Date.now() + ms;
  while (Date.now() < fin) {
    if (!vivo(pid)) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return !vivo(pid);
}

beforeEach(async () => {
  APP_PORT = await puertoDisponible();
  sandbox = makeSandbox();
});

afterEach(() => {
  for (const proceso of procesosCreados.splice(0)) {
    if (proceso.pid !== undefined && vivo(proceso.pid)) {
      try {
        process.kill(-proceso.pid, "SIGKILL");
      } catch {
        /* ya parado */
      }
    }
  }
  rmSync(sandbox.dir, { recursive: true, force: true });
});

describe("Lanzador · primer uso sin terminal (LAU-01 a LAU-04)", () => {
  it("LAU-01 no pide correo ni contraseña en la terminal y prepara la base con la instalación pendiente", () => {
    const res = runLauncher([], { stdin: "", stopAfter: "base" });
    expect(res.status, res.stderr).toBe(0);
    const salida = res.stdout + res.stderr;
    expect(salida).not.toMatch(/Correo|Contraseña|Repite/);
    expect(salida).toContain("la primera organización se crea en el navegador");
    expect(leerLineas(join(sandbox.testDir, "llamadas-pnpm"))).toEqual([]);
  });

  it("LAU-02 no genera SETUP_TOKEN ni lo deja en la configuración", () => {
    const res = runLauncher([], { stdin: "", stopAfter: "base" });
    expect(res.status, res.stderr).toBe(0);
    expect(leerEnv()).not.toContain("SETUP_TOKEN");
    expect(valorEnv("ENCRYPTION_MASTER_KEY").length).toBeGreaterThan(20);
  });

  it("LAU-03 una instalación a medias (owner_created) se cierra sin pedir datos", () => {
    writeFileSync(join(sandbox.testDir, "estado"), "owner_created\n");
    const res = runLauncher([], { stdin: "", stopAfter: "base" });
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout + res.stderr).not.toMatch(/Correo|Contraseña/);
    expect(leerLineas(join(sandbox.testDir, "llamadas-pnpm"))).toEqual(["finish"]);
    expect(readFileSync(join(sandbox.testDir, "estado"), "utf8").trim()).toBe("completed");
  });

  it("LAU-04 la base sin organización no se considera un fallo del lanzador", () => {
    const res = runLauncher([], { stdin: "", stopAfter: "base" });
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout + res.stderr).not.toMatch(/no quedó lista/);
  });
});

describe("Lanzador · segunda ejecución y secretos (LAU-05, LAU-09, LAU-10)", () => {
  it("LAU-05 con la instalación completa no pide nada", () => {
    writeFileSync(join(sandbox.testDir, "estado"), "completed\n");
    const res = runLauncher([], { stdin: "", stopAfter: "base" });
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout + res.stderr).not.toMatch(/Correo|Contraseña/);
    expect(leerLineas(join(sandbox.testDir, "llamadas-pnpm"))).toEqual([]);
  });

  it("LAU-09 ni la salida ni el log contienen secretos, correo ni contraseña", () => {
    const res = runLauncher([], { stdin: "", stopAfter: "base" });
    expect(res.status, res.stderr).toBe(0);
    const log = leerLineas(join(sandbox.state, "app.log")).join("\n");
    const todo = `${res.stdout}\n${res.stderr}\n${log}`;
    expect(valorEnv("ENCRYPTION_MASTER_KEY").length).toBeGreaterThan(20);
    expect(valorEnv("AUTH_SECRET").length).toBeGreaterThan(20);
    for (const secreto of [valorEnv("ENCRYPTION_MASTER_KEY"), valorEnv("AUTH_SECRET"), CLAVE, CORREO]) {
      expect(todo.includes(secreto), "un secreto aparece en la salida o en el log").toBe(false);
    }
  });

  it("LAU-10 .env.local en 600 y el directorio de estado en 700", () => {
    const res = runLauncher([], { stdin: "", stopAfter: "base" });
    expect(res.status, res.stderr).toBe(0);
    expect(statSync(join(sandbox.root, "apps", "web", ".env.local")).mode & 0o777).toBe(0o600);
    expect(statSync(sandbox.state).mode & 0o777).toBe(0o700);
  });

  it("las claves generadas no cambian en una segunda ejecución", () => {
    runLauncher([], { stdin: "", stopAfter: "base" });
    const primera = valorEnv("ENCRYPTION_MASTER_KEY");
    const segunda = runLauncher([], { stdin: "", stopAfter: "base" });
    expect(segunda.status, segunda.stderr).toBe(0);
    expect(valorEnv("ENCRYPTION_MASTER_KEY")).toBe(primera);
  });
});

describe("Lanzador · puerto y procesos (LAU-06 a LAU-08, LAU-11)", () => {
  it("LAU-06 puerto ocupado por otra aplicación: aviso claro, sin decir que la app ya está en marcha", async () => {
    const otra = await servirEnPuerto();
    try {
      const res = await runLauncherAsync([]);
      const salida = res.stdout + res.stderr;
      expect(res.status).not.toBe(0);
      expect(salida).toMatch(/otra aplicación|no arrancó el lanzador/);
      expect(salida).not.toMatch(/ya está en marcha/);
    } finally {
      await cerrar(otra);
    }
  });

  it("LAU-07 app del lanzador ya en marcha: abre el navegador sin arrancar otra instancia", async () => {
    const app = procesoDePrueba();
    const pid = app.pid!;
    mkdirSync(sandbox.state, { recursive: true });
    writeFileSync(join(sandbox.state, "app.pid"), `${pid}\n`);
    const servidor = await servirEnPuerto();
    try {
      const res = await runLauncherAsync([]);
      expect(res.status, res.stderr).toBe(0);
      expect(res.stdout).toContain("ya está en marcha");
      expect(leerLineas(join(sandbox.testDir, "llamadas-pnpm"))).toEqual([]);
    } finally {
      await cerrar(servidor);
      process.kill(-pid, "SIGTERM");
    }
  });

  it("LAU-08 --stop detiene el grupo de procesos que arrancó el lanzador", async () => {
    const app = procesoDePrueba();
    const pid = app.pid!;
    mkdirSync(sandbox.state, { recursive: true });
    writeFileSync(join(sandbox.state, "app.pid"), `${pid}\n`);
    try {
      const res = await runLauncherAsync(["--stop"]);
      expect(res.status, res.stderr).toBe(0);
      expect(res.stdout).toContain("App parada.");
      expect(existsSync(join(sandbox.state, "app.pid"))).toBe(false);
      expect(await esperarParada(pid)).toBe(true);
    } finally {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        /* ya parado */
      }
    }
  });

  it("LAU-11 --status y --stop sin app no cambian nada y lo dicen", () => {
    const estado = runLauncher(["--status"]);
    expect(estado.status).toBe(0);
    expect(estado.stdout).toContain("La app no está en marcha.");
    const parar = runLauncher(["--stop"]);
    expect(parar.status).toBe(0);
    expect(parar.stdout).toContain("no tiene ninguna app en marcha");
  });

  it("una opción desconocida se rechaza con código 2", () => {
    const res = runLauncher(["--no-existe"]);
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("Opción no reconocida");
  });
});
