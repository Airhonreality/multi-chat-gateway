import { spawn, spawnSync, type ChildProcess, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/* Examen QA, sección 1 (lanzador). Ejecuta el script real scripts/launcher/multichatgateway.sh con:
   - HOME, MCG_ROOT, MCG_STATE_DIR y MCG_DATA_DIR en carpetas temporales (nunca tu .env.local ni tu base);
   - un `pnpm` simulado en $HOME/.local/bin que hace de la instalación (estado y propietario);
   - procesos de prueba que se paran solo por su PID. Nunca se usa pkill ni se toca el puerto 3000.
   El puerto 50298 del lanzador debe estar libre; si no lo está, los casos que lo usan se omiten. */

const SCRIPT = fileURLToPath(new URL("../../../../scripts/launcher/multichatgateway.sh", import.meta.url));
const APP_PORT = 50298;
const CORREO = "ana@dominio.es";
const CLAVE = "clave-valida-123";

const STUB_PNPM = `#!/usr/bin/env bash
# Simulacro de pnpm para el examen del lanzador. Solo responde a las llamadas que hace el lanzador.
case "$*" in
  *db:migrate*) exit 0 ;;
  *"launcher-bootstrap.ts status"*) cat "$MCG_TEST_DIR/estado"; exit 0 ;;
  *"launcher-bootstrap.ts owner"*)
    IFS= read -r correo || correo=""
    IFS= read -r clave || clave=""
    printf '%s\\n' "$correo" >> "$MCG_TEST_DIR/llamadas-owner"
    printf '%s\\n' "$clave" >> "$MCG_TEST_DIR/claves-recibidas"
    [[ "$correo" == *@*.* ]] || exit 3
    (( \${#clave} >= 12 && \${#clave} <= 256 )) || exit 3
    echo completed > "$MCG_TEST_DIR/estado"
    exit 0 ;;
  *"launcher-bootstrap.ts finish"*) echo completed > "$MCG_TEST_DIR/estado"; exit 0 ;;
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

function llamadasOwner(): string[] {
  return leerLineas(join(sandbox.testDir, "llamadas-owner"));
}

function leerEnv(): string {
  return readFileSync(join(sandbox.root, "apps", "web", ".env.local"), "utf8");
}

function valorEnv(clave: string): string {
  const linea = leerEnv().split("\n").find((l) => l.startsWith(`${clave}=`));
  return linea ? linea.slice(clave.length + 1) : "";
}

/** Puerto libre comprobando la conexión (sin matar nada). */
async function puertoLibre(port: number): Promise<boolean> {
  const { connect } = await import("node:net");
  return new Promise((resolve) => {
    const socket = connect({ port, host: "127.0.0.1" });
    socket.once("connect", () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("error", () => resolve(true));
  });
}

const PUERTO_LIBRE = await puertoLibre(APP_PORT);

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
  return spawn("sleep", ["120"], { detached: true, stdio: "ignore" });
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

beforeEach(() => {
  sandbox = makeSandbox();
});

afterEach(() => {
  rmSync(sandbox.dir, { recursive: true, force: true });
});

describe("Lanzador · primera ejecución (LAU-01 a LAU-04)", () => {
  it("LAU-01 pide solo correo, contraseña y su repetición, y crea el propietario", () => {
    // Con tubería `read -p` no imprime el texto del aviso: se comprueba por lo que llega al propietario.
    const res = runLauncher([], { stdin: `${CORREO}\n${CLAVE}\n${CLAVE}\n`, stopAfter: "owner" });
    expect(res.status, res.stderr).toBe(0);
    expect(llamadasOwner()).toEqual([CORREO]);
    expect(leerLineas(join(sandbox.testDir, "claves-recibidas"))).toEqual([CLAVE]);
  });

  it("LAU-02 un correo sin formato válido se rechaza y vuelve a pedirlo", () => {
    const res = runLauncher([], {
      stdin: `ana-sin-arroba\n${CLAVE}\n${CLAVE}\n${CORREO}\n${CLAVE}\n${CLAVE}\n`,
      stopAfter: "owner",
    });
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout + res.stderr).toContain("Revisa los datos");
    expect(llamadasOwner()).toEqual(["ana-sin-arroba", CORREO]);
  });

  it("LAU-03 contraseña de menos de 12 caracteres: se rechaza sin llegar al propietario", () => {
    const res = runLauncher([], {
      stdin: `${CORREO}\ncorta-1234\ncorta-1234\n${CORREO}\n${CLAVE}\n${CLAVE}\n`,
      stopAfter: "owner",
    });
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout + res.stderr).toContain("al menos 12 caracteres");
    expect(llamadasOwner()).toEqual([CORREO]);
    expect(leerLineas(join(sandbox.testDir, "claves-recibidas"))).toEqual([CLAVE]);
  });

  it("LAU-04 contraseña repetida distinta: se avisa y no se crea nada", () => {
    const res = runLauncher([], {
      stdin: `${CORREO}\n${CLAVE}\nclave-otra-456\n${CORREO}\n${CLAVE}\n${CLAVE}\n`,
      stopAfter: "owner",
    });
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout + res.stderr).toContain("no coinciden");
    expect(llamadasOwner()).toEqual([CORREO]);
  });
});

describe("Lanzador · segunda ejecución y secretos (LAU-05, LAU-09, LAU-10)", () => {
  it("LAU-05 con propietario ya creado no pide nada", () => {
    writeFileSync(join(sandbox.testDir, "estado"), "completed\n");
    const res = runLauncher([], { stdin: "", stopAfter: "owner" });
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout + res.stderr).not.toContain("Correo:");
    expect(llamadasOwner()).toEqual([]);
  });

  it("LAU-09 ni la salida ni el log contienen secretos, correo ni contraseña", () => {
    const res = runLauncher([], { stdin: `${CORREO}\n${CLAVE}\n${CLAVE}\n`, stopAfter: "owner" });
    expect(res.status, res.stderr).toBe(0);
    const log = leerLineas(join(sandbox.state, "app.log")).join("\n");
    const todo = `${res.stdout}\n${res.stderr}\n${log}`;
    expect(valorEnv("ENCRYPTION_MASTER_KEY").length).toBeGreaterThan(20);
    for (const secreto of [valorEnv("ENCRYPTION_MASTER_KEY"), valorEnv("AUTH_SECRET"), valorEnv("SETUP_TOKEN"), CLAVE, CORREO]) {
      expect(todo.includes(secreto), "un secreto aparece en la salida o en el log").toBe(false);
    }
  });

  it("LAU-10 .env.local en 600 y el directorio de estado en 700", () => {
    const res = runLauncher([], { stdin: `${CORREO}\n${CLAVE}\n${CLAVE}\n`, stopAfter: "owner" });
    expect(res.status, res.stderr).toBe(0);
    expect(statSync(join(sandbox.root, "apps", "web", ".env.local")).mode & 0o777).toBe(0o600);
    expect(statSync(sandbox.state).mode & 0o777).toBe(0o700);
  });

  it("las claves generadas no cambian en una segunda ejecución", () => {
    runLauncher([], { stdin: `${CORREO}\n${CLAVE}\n${CLAVE}\n`, stopAfter: "owner" });
    const primera = valorEnv("ENCRYPTION_MASTER_KEY");
    const segunda = runLauncher([], { stdin: "", stopAfter: "owner" });
    expect(segunda.status, segunda.stderr).toBe(0);
    expect(valorEnv("ENCRYPTION_MASTER_KEY")).toBe(primera);
  });
});

describe("Lanzador · puerto y procesos (LAU-06 a LAU-08, LAU-11)", () => {
  it.skipIf(!PUERTO_LIBRE)("LAU-06 puerto ocupado por otra aplicación: aviso claro, sin decir que la app ya está en marcha", async () => {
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

  it.skipIf(!PUERTO_LIBRE)("LAU-07 app del lanzador ya en marcha: abre el navegador sin arrancar otra instancia", async () => {
    const app = procesoDePrueba();
    const pid = app.pid!;
    mkdirSync(sandbox.state, { recursive: true });
    writeFileSync(join(sandbox.state, "app.pid"), `${pid}\n`);
    const servidor = await servirEnPuerto();
    try {
      const res = await runLauncherAsync([]);
      expect(res.status, res.stderr).toBe(0);
      expect(res.stdout).toContain("ya está en marcha");
      expect(llamadasOwner()).toEqual([]);
    } finally {
      await cerrar(servidor);
      process.kill(-pid, "SIGTERM");
    }
  });

  it.skipIf(!PUERTO_LIBRE)("LAU-08 --stop detiene el grupo de procesos que arrancó el lanzador", async () => {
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
