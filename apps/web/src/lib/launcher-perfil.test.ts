import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

/* Perfil de prueba aparte del lanzador (docs/launcher-perfil-limpio.md). Ejecuta el script real
   scripts/launcher/multichatgateway.sh con:
   - HOME, MCG_ROOT y el pnpm de prueba en carpetas temporales bajo ~/.cache/mcg-work (nunca /tmp, es RAM):
     las rutas "vivas" por defecto de estas pruebas caen dentro de esa carpeta, no en tu base ni en tu estado;
   - un entorno construido a mano (sin heredar variables MCG_* de tu terminal);
   - puertos libres que elige el sistema, salvo en las pruebas que comprueban los puertos vivos.
   Solo se usa --dry-run o --stop, o un arranque que para antes del servidor (MCG_STOP_AFTER=base). Nada arranca la app. */

const LANZADOR = fileURLToPath(new URL("../../../../scripts/launcher/multichatgateway.sh", import.meta.url));
const REPO = realpathSync(resolve(dirname(LANZADOR), "../.."));
const WORK = join(homedir(), ".cache", "mcg-work");

const STUB_PNPM = `#!/usr/bin/env bash
# Simulacro de pnpm para las pruebas del perfil: solo responde a lo que hace el lanzador antes del servidor.
case "$*" in
  *db:migrate*) exit 0 ;;
  *"launcher-bootstrap.ts status"*) cat "$MCG_TEST_DIR/estado"; exit 0 ;;
esac
exit 0
`;

interface Caja {
  dir: string;
  home: string;
  root: string;
  testDir: string;
  perfil: string;
}

const cajas: Caja[] = [];
const procesos: ChildProcess[] = [];
let puertoApp = 0;

/** Puerto libre elegido por el sistema: se reserva y se suelta antes de usarlo. */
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

function crearCaja(): Caja {
  mkdirSync(WORK, { recursive: true });
  const dir = mkdtempSync(join(WORK, "launcher-perfil-"));
  const home = join(dir, "home");
  const root = join(dir, "root");
  const testDir = join(dir, "test");
  const bin = join(home, ".local", "bin");
  for (const p of [
    bin,
    join(root, "node_modules"),
    join(root, "apps", "web", "node_modules"),
    join(root, "apps", "gateway-baileys", "node_modules"),
    testDir,
  ]) {
    mkdirSync(p, { recursive: true });
  }
  writeFileSync(join(bin, "pnpm"), STUB_PNPM, { mode: 0o755 });
  writeFileSync(join(testDir, "estado"), "pending\n");
  const caja = { dir, home, root, testDir, perfil: join(dir, "perfil-prueba-limpia") };
  cajas.push(caja);
  return caja;
}

/** Entorno explícito del lanzador. Un valor undefined quita la variable. */
function entorno(caja: Caja, extra: Record<string, string | undefined> = {}): typeof process.env {
  const base: Record<string, string | undefined> = {
    NODE_ENV: "test",
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: caja.home,
    MCG_ROOT: caja.root,
    MCG_TEST_DIR: caja.testDir,
    MCG_NO_BROWSER: "1",
    MCG_NO_WAIT: "1",
    MCG_NO_NOTIFY: "1",
    MCG_APP_PORT: String(puertoApp),
    ...extra,
  };
  const env = {} as typeof process.env;
  for (const [clave, valor] of Object.entries(base)) {
    if (valor !== undefined) env[clave] = valor;
  }
  return env;
}

function lanzar(caja: Caja, args: string[], extra: Record<string, string | undefined> = {}) {
  return spawnSync("bash", [LANZADOR, ...args], { env: entorno(caja, extra), encoding: "utf8", timeout: 60_000 });
}

/** Proceso de prueba que es líder de su propio grupo (como lo deja el lanzador con setsid). */
function procesoDePrueba(): ChildProcess {
  const proceso = spawn("sleep", ["120"], { detached: true, stdio: "ignore" });
  procesos.push(proceso);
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

function salida(r: { stdout: string; stderr: string }): string {
  return `${r.stdout}\n${r.stderr}`;
}

async function conPuerto(): Promise<void> {
  puertoApp = await puertoDisponible();
}

afterEach(() => {
  for (const proceso of procesos.splice(0)) {
    if (proceso.pid !== undefined && vivo(proceso.pid)) {
      try {
        process.kill(-proceso.pid, "SIGKILL");
      } catch {
        /* ya parado */
      }
    }
  }
  for (const caja of cajas.splice(0)) {
    rmSync(caja.dir, { recursive: true, force: true });
  }
});

describe("Lanzador · rutas y puertos del perfil (--dry-run, no cambia nada)", () => {
  it("PERF-01 sin perfil, las rutas y puertos son los de siempre", async () => {
    await conPuerto();
    const caja = crearCaja();
    const r = lanzar(caja, ["--dry-run"]);
    expect(r.status, r.stderr).toBe(0);
    const texto = salida(r);
    expect(texto).toContain(`${caja.home}/.local/share/multichatgateway/pglite`);
    expect(texto).toContain(`${caja.home}/.local/state/multichatgateway/app.log`);
    expect(texto).toContain(`${caja.home}/.cache/mcg-run`);
    expect(texto).toContain(`${caja.root}/apps/gateway-baileys/data`);
    expect(texto).toContain("Puerto del gateway:    8080");
    expect(texto).toContain("Veredicto:             el arranque sería posible");
    expect(texto).not.toContain("Perfil:                " + caja.perfil);
  });

  it("PERF-02 con --perfil, todas las rutas cuelgan de la carpeta del perfil con puertos propios, y no crea nada", async () => {
    await conPuerto();
    const caja = crearCaja();
    const r = lanzar(caja, ["--perfil", caja.perfil, "--dry-run"], { MCG_APP_PORT: undefined });
    expect(r.status, r.stderr).toBe(0);
    const texto = salida(r);
    for (const ruta of ["pglite", "state", "run", "gateway-data", "captures", "captures-cold", "secretos.env"]) {
      expect(texto, ruta).toContain(join(caja.perfil, ruta));
    }
    expect(texto).toContain("Puerto del gateway:    8091");
    expect(texto).toContain("50497");
    expect(texto).not.toContain(`${caja.home}/.cache/mcg-run`);
    expect(texto).not.toContain(`${caja.home}/.local/share/multichatgateway`);
    expect(existsSync(caja.perfil), "el dry-run no debe crear la carpeta del perfil").toBe(false);
  });

  it("PERF-03 MCG_PERFIL equivale a --perfil", () => {
    const caja = crearCaja();
    const r = lanzar(caja, ["--dry-run"], { MCG_PERFIL: caja.perfil });
    expect(r.status, r.stderr).toBe(0);
    expect(salida(r)).toContain(join(caja.perfil, "pglite"));
  });

  it("PERF-04 perfil.env fija los puertos; una variable de entorno gana sobre perfil.env", () => {
    const caja = crearCaja();
    mkdirSync(caja.perfil, { recursive: true });
    writeFileSync(join(caja.perfil, "perfil.env"), "# puertos del perfil\nMCG_APP_PORT=50499\nMCG_GATEWAY_PORT=8092\n");
    const solo = lanzar(caja, ["--perfil", caja.perfil, "--dry-run"], { MCG_APP_PORT: undefined });
    expect(solo.status, solo.stderr).toBe(0);
    expect(salida(solo)).toContain("Puerto del gateway:    8092");
    expect(salida(solo)).toContain("50499");
    const conVariable = lanzar(caja, ["--perfil", caja.perfil, "--dry-run"], { MCG_APP_PORT: undefined, MCG_GATEWAY_PORT: "8093" });
    expect(conVariable.status, conVariable.stderr).toBe(0);
    expect(salida(conVariable)).toContain("Puerto del gateway:    8093");
  });

  it("PERF-05 perfil.env con una clave que no admite el lanzador: rechazado", () => {
    const caja = crearCaja();
    mkdirSync(caja.perfil, { recursive: true });
    writeFileSync(join(caja.perfil, "perfil.env"), "DATABASE_URL=postgres://otra-base\n");
    const r = lanzar(caja, ["--perfil", caja.perfil, "--dry-run"]);
    expect(r.status).toBe(3);
    expect(salida(r)).toContain("perfil.env solo admite MCG_APP_PORT y MCG_GATEWAY_PORT");
    expect(salida(r)).not.toContain("postgres://");
  });

  it("PERF-06 un puerto vivo (8080 o 50298) impide el perfil", () => {
    const caja = crearCaja();
    for (const [variable, puerto] of [
      ["MCG_GATEWAY_PORT", "8080"],
      ["MCG_APP_PORT", "50298"],
    ] as const) {
      const r = lanzar(caja, ["--perfil", caja.perfil, "--dry-run"], { [variable]: puerto });
      expect(r.status, variable).toBe(3);
      expect(salida(r), variable).toContain(`${variable} ${puerto} es un puerto del stack vivo`);
    }
  });

  it("PERF-07 un perfil que cae sobre la base, el estado o el runtime vivos se rechaza", () => {
    const caja = crearCaja();
    const destinos = [
      join(caja.home, ".local", "share", "multichatgateway"),
      join(caja.home, ".cache", "mcg-run"),
      join(caja.home, ".local", "state"),
    ];
    for (const destino of destinos) {
      const r = lanzar(caja, ["--perfil", destino, "--dry-run"]);
      expect(r.status, destino).toBe(3);
      expect(salida(r), destino).toContain("se solapa con una ruta del stack vivo");
    }
  });

  it("PERF-08 un perfil dentro del repositorio vivo (apps/web) se rechaza: ahí está .env.local", () => {
    const caja = crearCaja();
    const r = lanzar(caja, ["--perfil", join(REPO, "apps", "web"), "--dry-run"]);
    expect(r.status).toBe(3);
    expect(salida(r)).toContain(join(REPO, "apps", "web", ".env.local"));
  });

  it("PERF-09 el código del stack vivo no puede ser el árbol del perfil", () => {
    const caja = crearCaja();
    const r = lanzar(caja, ["--perfil", caja.perfil, "--dry-run"], { MCG_ROOT: REPO });
    expect(r.status).toBe(3);
    expect(salida(r)).toContain("es el del stack vivo");
  });

  it("PERF-10 un árbol de código con apps/web/.env.local se rechaza y el fichero no se toca", () => {
    const caja = crearCaja();
    const envLocal = join(caja.root, "apps", "web", ".env.local");
    writeFileSync(envLocal, "CLAVE_DE_PRUEBA=valor-de-prueba\n");
    const r = lanzar(caja, ["--perfil", caja.perfil, "--dry-run"]);
    expect(r.status).toBe(3);
    expect(salida(r)).toContain("Next cargaría sus claves en el perfil");
    expect(readFileSync(envLocal, "utf8")).toBe("CLAVE_DE_PRUEBA=valor-de-prueba\n");
  });

  it("PERF-11 un perfil rechazado no escribe nada en la ruta viva que señala (ni con --stop)", () => {
    const caja = crearCaja();
    const estadoVivo = join(caja.home, ".local", "state", "multichatgateway");
    const r = lanzar(caja, ["--perfil", estadoVivo, "--stop"]);
    expect(r.status).toBe(3);
    expect(existsSync(join(estadoVivo, "gateway-parada-manual.json"))).toBe(false);
    expect(existsSync(join(estadoVivo, "app.log"))).toBe(false);
  });

  it("PERF-12 con puertos iguales (app y gateway) no se arranca", () => {
    const caja = crearCaja();
    const r = lanzar(caja, ["--perfil", caja.perfil, "--dry-run"], { MCG_APP_PORT: "50497", MCG_GATEWAY_PORT: "50497" });
    expect(r.status).toBe(3);
    expect(salida(r)).toContain("no pueden usar el mismo puerto");
  });

  it("PERF-13 un puerto no válido se rechaza sin usar 8080 en silencio", () => {
    const caja = crearCaja();
    const r = lanzar(caja, ["--perfil", caja.perfil, "--dry-run"], { MCG_GATEWAY_PORT: "abc" });
    expect(r.status).toBe(3);
    expect(salida(r)).toContain("MCG_GATEWAY_PORT no es un puerto válido");
  });

  it("PERF-14 --perfil sin carpeta y una opción junto a otra acción dan uso (código 2)", () => {
    const caja = crearCaja();
    expect(lanzar(caja, ["--perfil"]).status).toBe(2);
    expect(lanzar(caja, ["--perfil", ""]).status).toBe(2);
    expect(lanzar(caja, ["--stop", "--status"]).status).toBe(2);
  });
});

describe("Lanzador · --stop: pid del gateway en MCG_RUN_DIR y servicio de uso diario", () => {
  it("STOP-01 con --perfil, --stop para el gateway cuyo pid está en el runtime del perfil", async () => {
    await conPuerto();
    const caja = crearCaja();
    const gateway = procesoDePrueba();
    mkdirSync(join(caja.perfil, "run"), { recursive: true });
    writeFileSync(join(caja.perfil, "run", "gateway.pid"), `${gateway.pid}\n`);
    const r = lanzar(caja, ["--perfil", caja.perfil, "--stop"]);
    expect(r.status, r.stderr).toBe(0);
    expect(await esperarParada(gateway.pid!)).toBe(true);
    expect(existsSync(join(caja.perfil, "run", "gateway.pid"))).toBe(false);
  });

  it("STOP-02 sin perfil, --stop lee gateway.pid de ~/.cache/mcg-run (no del estado) y para WhatsApp aunque la app esté cerrada", async () => {
    const caja = crearCaja();
    const gateway = procesoDePrueba();
    const señuelo = procesoDePrueba();
    mkdirSync(join(caja.home, ".cache", "mcg-run"), { recursive: true });
    writeFileSync(join(caja.home, ".cache", "mcg-run", "gateway.pid"), `${gateway.pid}\n`);
    mkdirSync(join(caja.home, ".local", "state", "multichatgateway"), { recursive: true });
    writeFileSync(join(caja.home, ".local", "state", "multichatgateway", "gateway.pid"), `${señuelo.pid}\n`);
    const r = lanzar(caja, ["--stop"]);
    expect(r.status, r.stderr).toBe(0);
    expect(await esperarParada(gateway.pid!)).toBe(true);
    expect(vivo(señuelo.pid!), "el pid de la carpeta de estado no se debe tocar").toBe(true);
  });

  it("STOP-03 con --perfil no toca el servicio de WhatsApp de uso diario; sin perfil sí lo para", () => {
    const caja = crearCaja();
    const unidadDir = join(caja.home, ".config", "systemd", "user");
    mkdirSync(unidadDir, { recursive: true });
    writeFileSync(join(unidadDir, "multichatgateway-gateway.service"), "[Unit]\n");
    const systemctl = join(caja.dir, "systemctl");
    writeFileSync(systemctl, '#!/usr/bin/env bash\necho "$@" >>"$MCG_TEST_DIR/systemctl.log"\n', { mode: 0o755 });
    const marca = join(caja.testDir, "systemctl.log");

    const conPerfil = lanzar(caja, ["--perfil", caja.perfil, "--stop"], { MCG_SYSTEMCTL: systemctl });
    expect(conPerfil.status, conPerfil.stderr).toBe(0);
    expect(existsSync(marca), "con perfil no se llama a systemctl").toBe(false);

    const sinPerfil = lanzar(caja, ["--stop"], { MCG_SYSTEMCTL: systemctl });
    expect(sinPerfil.status, sinPerfil.stderr).toBe(0);
    expect(readFileSync(marca, "utf8")).toContain("--user stop multichatgateway-gateway.service");
  });
});

describe("Lanzador · arranque con perfil hasta la base (MCG_STOP_AFTER=base)", () => {
  it("ARR-01 crea el perfil con su base, su log y secretos.env (600); el árbol de código no recibe .env.local", async () => {
    await conPuerto();
    const caja = crearCaja();
    const r = lanzar(caja, ["--perfil", caja.perfil], { MCG_STOP_AFTER: "base" });
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(join(caja.perfil, "pglite"))).toBe(true);
    expect(existsSync(join(caja.perfil, "state", "app.log"))).toBe(true);
    expect(existsSync(join(caja.perfil, "gateway-data"))).toBe(true);
    const secretos = join(caja.perfil, "secretos.env");
    expect(statSync(secretos).mode & 0o777).toBe(0o600);
    const contenido = readFileSync(secretos, "utf8");
    const clave = /^ENCRYPTION_MASTER_KEY=(.+)$/m.exec(contenido)?.[1] ?? "";
    expect(clave.length).toBeGreaterThan(20);
    expect(existsSync(join(caja.root, "apps", "web", ".env.local"))).toBe(false);
    const log = readFileSync(join(caja.perfil, "state", "app.log"), "utf8");
    expect(salida(r) + log).not.toContain(clave);
  });

  it("ARR-02 una segunda ejecución del perfil reutiliza sus claves", async () => {
    await conPuerto();
    const caja = crearCaja();
    lanzar(caja, ["--perfil", caja.perfil], { MCG_STOP_AFTER: "base" });
    const primera = /^ENCRYPTION_MASTER_KEY=(.+)$/m.exec(readFileSync(join(caja.perfil, "secretos.env"), "utf8"))?.[1];
    const segunda = lanzar(caja, ["--perfil", caja.perfil], { MCG_STOP_AFTER: "base" });
    expect(segunda.status, segunda.stderr).toBe(0);
    const despues = /^ENCRYPTION_MASTER_KEY=(.+)$/m.exec(readFileSync(join(caja.perfil, "secretos.env"), "utf8"))?.[1];
    expect(primera).toBeTruthy();
    expect(despues).toBe(primera);
  });
});
