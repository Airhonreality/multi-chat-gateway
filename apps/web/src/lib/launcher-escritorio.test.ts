import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

/* Acceso directo de un perfil de prueba (scripts/launcher/install-desktop.sh --perfil DIR). Se ejecuta una COPIA del
   instalador y del lanzador en una carpeta temporal bajo ~/.cache/mcg-work (nunca /tmp), con MCG_INSTALL_PREFIX
   apuntando a una carpeta de prueba: no se toca tu menú de aplicaciones ni tu escritorio. */

const REPO_SCRIPTS = resolve(fileURLToPath(new URL("../../../../scripts/launcher/", import.meta.url)));
// rutas.sh es la fuente de las rutas del lanzador: el lanzador copiado no arranca sin él.
const FICHEROS = ["install-desktop.sh", "multichatgateway.sh", "rutas.sh", "multichatgateway.desktop"];
const WORK = join(homedir(), ".cache", "mcg-work");
const cajas: string[] = [];

interface Caja {
  dir: string;
  home: string;
  prefijo: string;
  launcher: string;
  apps: string;
  escritorio: string;
  principal: string;
  instalador: string;
}

async function puertoDisponible(): Promise<number> {
  return new Promise((resolveP, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolveP(port));
    });
  });
}

function crearCaja(): Caja {
  mkdirSync(WORK, { recursive: true });
  const dir = realpathSync(mkdtempSync(join(WORK, "escritorio-")));
  cajas.push(dir);
  const home = join(dir, "home");
  const raiz = join(dir, "raiz");
  const prefijo = join(dir, "prefijo");
  const destino = join(raiz, "scripts", "launcher");
  mkdirSync(destino, { recursive: true });
  for (const f of FICHEROS) {
    copyFileSync(join(REPO_SCRIPTS, f), join(destino, f));
  }
  for (const p of [join(home, ".local", "bin"), join(raiz, "apps", "web"), join(prefijo, "Desktop")]) {
    mkdirSync(p, { recursive: true });
  }
  const apps = join(prefijo, ".local", "share", "applications");
  mkdirSync(apps, { recursive: true });
  return {
    dir,
    home,
    prefijo,
    launcher: join(destino, "multichatgateway.sh"),
    apps,
    escritorio: join(prefijo, "Desktop"),
    principal: join(apps, "multichatgateway.desktop"),
    instalador: join(destino, "install-desktop.sh"),
  };
}

/** Entorno explícito del instalador. No hereda ninguna variable MCG_* de tu terminal. */
function entorno(caja: Caja, puertoApp: number): typeof process.env {
  return {
    NODE_ENV: "test",
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: caja.home,
    MCG_INSTALL_PREFIX: caja.prefijo,
    MCG_NO_NOTIFY: "1",
    MCG_NO_BROWSER: "1",
    MCG_APP_PORT: String(puertoApp),
  };
}

function instalar(caja: Caja, args: string[], puertoApp: number) {
  return spawnSync("bash", [caja.instalador, ...args], { env: entorno(caja, puertoApp), encoding: "utf8", timeout: 60_000 });
}

function huella(ruta: string): string {
  return createHash("sha256").update(readFileSync(ruta)).digest("hex");
}

function ficherosDeAcceso(caja: Caja): string[] {
  return readdirSync(caja.apps).filter((f) => f.endsWith(".desktop")).sort();
}

afterEach(() => {
  for (const dir of cajas.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("Acceso directo de escritorio · perfil de prueba", () => {
  it("ESC-01 el acceso principal sigue igual: Exec y Path del repositorio, sin --perfil", async () => {
    const caja = crearCaja();
    const r = instalar(caja, [], await puertoDisponible());
    expect(r.status, r.stderr).toBe(0);
    const texto = readFileSync(caja.principal, "utf8");
    expect(texto).toContain("Name=MultiChat Gateway\n");
    expect(texto).toContain(`Exec=${caja.launcher}\n`);
    expect(texto).not.toContain("--perfil");
    expect(existsSync(join(caja.escritorio, "multichatgateway.desktop"))).toBe(true);
  });

  it("ESC-02 --perfil crea un SEGUNDO acceso con su nombre y no cambia el principal", async () => {
    const caja = crearCaja();
    const puerto = await puertoDisponible();
    expect(instalar(caja, [], puerto).status).toBe(0);
    const antes = huella(caja.principal);
    const perfil = join(caja.dir, "perfil-prueba-limpia");
    const r = instalar(caja, ["--perfil", perfil, "--nombre", "MultiChat Gateway (prueba limpia)"], puerto);
    expect(r.status, r.stderr).toBe(0);
    expect(huella(caja.principal), "el acceso principal no debe cambiar").toBe(antes);
    const perfilApps = join(caja.apps, "multichatgateway-perfil-prueba-limpia.desktop");
    const perfilEscritorio = join(caja.escritorio, "multichatgateway-perfil-prueba-limpia.desktop");
    expect(existsSync(perfilApps)).toBe(true);
    expect(existsSync(perfilEscritorio)).toBe(true);
    const texto = readFileSync(perfilApps, "utf8");
    expect(texto).toContain("Name=MultiChat Gateway (prueba limpia)\n");
    expect(texto).toContain(`Exec="${caja.launcher}" --perfil "${perfil}"\n`);
    expect(texto).toContain(`Path=${join(caja.dir, "raiz")}\n`);
    expect(ficherosDeAcceso(caja)).toEqual(["multichatgateway-perfil-prueba-limpia.desktop", "multichatgateway.desktop"]);
  });

  it("ESC-03 --perfil DIR --desinstalar quita solo ese acceso", async () => {
    const caja = crearCaja();
    const puerto = await puertoDisponible();
    const perfil = join(caja.dir, "perfil-prueba-limpia");
    expect(instalar(caja, [], puerto).status).toBe(0);
    expect(instalar(caja, ["--perfil", perfil], puerto).status).toBe(0);
    const antes = huella(caja.principal);
    const r = instalar(caja, ["--perfil", perfil, "--desinstalar"], puerto);
    expect(r.status, r.stderr).toBe(0);
    expect(ficherosDeAcceso(caja)).toEqual(["multichatgateway.desktop"]);
    expect(huella(caja.principal)).toBe(antes);
    expect(existsSync(join(caja.escritorio, "multichatgateway-perfil-prueba-limpia.desktop"))).toBe(false);
  });

  it("ESC-04 un perfil que toca el stack vivo no crea ningún acceso (se valida antes con el lanzador)", async () => {
    const caja = crearCaja();
    const puerto = await puertoDisponible();
    expect(instalar(caja, [], puerto).status).toBe(0);
    const r = instalar(caja, ["--perfil", join(caja.home, ".cache", "mcg-run")], puerto);
    expect(r.status).not.toBe(0);
    expect(r.stdout + r.stderr).toContain("se solapa con una ruta del stack vivo");
    expect(ficherosDeAcceso(caja)).toEqual(["multichatgateway.desktop"]);
  });

  it("ESC-05 --nombre sin --perfil es un error de uso; un nombre con comillas se rechaza sin crear nada", async () => {
    const caja = crearCaja();
    const puerto = await puertoDisponible();
    expect(instalar(caja, [], puerto).status).toBe(0);
    expect(instalar(caja, ["--nombre", "Otro"], puerto).status).toBe(2);
    const r = instalar(caja, ["--perfil", join(caja.dir, "perfil-x"), "--nombre", 'Con "comillas"'], puerto);
    expect(r.status).toBe(1);
    expect(ficherosDeAcceso(caja)).toEqual(["multichatgateway.desktop"]);
  });
});
