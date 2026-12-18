import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/*
 * Pruebas de scripts/gateway-control.sh con un comando de arranque inocuo (sleep). No toca el gateway real: el
 * lock, el pidfile y los logs viven en una carpeta temporal bajo ~/.cache/mcg-work.
 */
const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "gateway-control.sh");
const WORK = path.join(homedir(), ".cache", "mcg-work");

let base: string;
let entorno: Record<string, string>;
const pidsExternos: number[] = [];

beforeEach(() => {
  mkdirSync(WORK, { recursive: true });
  base = mkdtempSync(path.join(WORK, "gateway-control-"));
  mkdirSync(path.join(base, "root"), { recursive: true });
  entorno = {
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? homedir(),
    MCG_ROOT: path.join(base, "root"),
    MCG_RUN_DIR: path.join(base, "run"),
    MCG_STATE_DIR: path.join(base, "state"),
    MCG_OPERATOR: "prueba",
    MCG_GATEWAY_START_CMD: "exec sleep 300",
  };
});

afterEach(() => {
  // Siempre se intenta parar lo que se haya arrancado en la prueba, sin tocar nada fuera de la carpeta temporal.
  spawnSync("bash", [SCRIPT, "stop"], { env: { ...process.env, ...entorno, MCG_OPERATOR: "limpieza" }, timeout: 30_000 });
  for (const pid of pidsExternos.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // ya terminado
    }
  }
  rmSync(base, { recursive: true, force: true });
});

function ctl(args: string[], extra: Record<string, string | undefined> = {}) {
  const env: Record<string, string> = { ...entorno };
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return spawnSync("bash", [SCRIPT, ...args], { env, encoding: "utf8", timeout: 30_000 });
}

function logCtl(): string[] {
  const ruta = path.join(entorno.MCG_STATE_DIR!, "gateway-control.log");
  return existsSync(ruta) ? readFileSync(ruta, "utf8").split("\n").filter((l) => l.length > 0) : [];
}

function pidArchivo(): number | null {
  const ruta = path.join(entorno.MCG_RUN_DIR!, "gateway.pid");
  return existsSync(ruta) ? Number(readFileSync(ruta, "utf8").trim()) : null;
}

function vivo(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("gateway-control.sh", () => {
  it("start y restart exigen MCG_OPERATOR y no arrancan nada sin él", () => {
    const sinOperador = ctl(["start"], { MCG_OPERATOR: undefined });
    expect(sinOperador.status).toBe(2);
    expect(sinOperador.stderr).toMatch(/MCG_OPERATOR/);
    expect(ctl(["restart"], { MCG_OPERATOR: undefined }).status).toBe(2);
    expect(pidArchivo()).toBeNull();
  });

  it("start arranca el comando, toma el lock, guarda el pid, manda su salida a gateway.log y registra al operador", () => {
    const r = ctl(["start"], { MCG_GATEWAY_START_CMD: "echo hola-desde-el-gateway; exec sleep 300" });
    expect(r.status).toBe(0);
    const pid = pidArchivo();
    expect(pid).not.toBeNull();
    expect(vivo(pid!)).toBe(true);
    expect(ctl(["status"]).stdout).toMatch(/en marcha/);

    // La salida del proceso va al fichero propio, no a la terminal del operador.
    const gatewayLog = path.join(entorno.MCG_STATE_DIR!, "gateway.log");
    expect(readFileSync(gatewayLog, "utf8")).toContain("hola-desde-el-gateway");

    const lineas = logCtl();
    expect(lineas.some((l) => l.includes("accion=run") && l.includes("operador=prueba") && l.includes("resultado=ok"))).toBe(true);
    expect(lineas.some((l) => l.includes("accion=start") && l.includes("operador=prueba") && l.includes("resultado=ok"))).toBe(true);
  });

  it("dos starts simultáneos: solo uno arranca, el otro falla y no queda un segundo proceso", async () => {
    const lanzar = () =>
      new Promise<number | null>((resolve) => {
        const hijo = spawn("bash", [SCRIPT, "start"], { env: entorno, stdio: "ignore" });
        hijo.on("close", (code) => resolve(code));
      });
    const [a, b] = await Promise.all([lanzar(), lanzar()]);
    expect([a, b].sort()).toEqual([0, 1]);

    const runs = logCtl().filter((l) => l.includes("accion=run") && l.includes("resultado=ok"));
    expect(runs).toHaveLength(1);
    const starts = logCtl().filter((l) => l.includes("accion=start"));
    expect(starts.filter((l) => l.includes("resultado=ok"))).toHaveLength(1);
    expect(starts.filter((l) => !l.includes("resultado=ok"))).toHaveLength(1);
    expect(vivo(pidArchivo()!)).toBe(true);
  });

  it("si otro proceso ya tiene el lock, start no arranca nada", () => {
    mkdirSync(entorno.MCG_RUN_DIR!, { recursive: true });
    const ocupante = spawn("flock", ["-x", path.join(entorno.MCG_RUN_DIR!, "gateway.lock"), "-c", "sleep 30"], {
      stdio: "ignore",
    });
    if (ocupante.pid !== undefined) pidsExternos.push(ocupante.pid);
    // Espera breve a que el ocupante tome el lock.
    spawnSync("sleep", ["0.5"]);

    const r = ctl(["start"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr + r.stdout).toMatch(/ya hay un gateway|lock/i);
    expect(pidArchivo()).toBeNull();
  });

  it("stop para el gateway, deja el lock libre y registra al operador", () => {
    expect(ctl(["start"]).status).toBe(0);
    const pid = pidArchivo()!;
    const r = ctl(["stop"], { MCG_OPERATOR: "operador-parada" });
    expect(r.status).toBe(0);
    expect(vivo(pid)).toBe(false);
    expect(ctl(["status"]).stdout).toMatch(/parado/);
    expect(logCtl().some((l) => l.includes("accion=stop") && l.includes("operador=operador-parada"))).toBe(true);
  });

  it("restart para y vuelve a arrancar con otro pid, registrando al operador", () => {
    expect(ctl(["start"]).status).toBe(0);
    const anterior = pidArchivo()!;
    const r = ctl(["restart"], { MCG_OPERATOR: "operador-reinicio" });
    expect(r.status).toBe(0);
    const nuevo = pidArchivo()!;
    expect(nuevo).not.toBe(anterior);
    expect(vivo(nuevo)).toBe(true);
    expect(vivo(anterior)).toBe(false);
    expect(logCtl().some((l) => l.includes("accion=restart") && l.includes("operador=operador-reinicio"))).toBe(true);
  });

  it("stop no mata un pid del pidfile si nadie tiene el lock (pidfile obsoleto o ajeno)", () => {
    mkdirSync(entorno.MCG_RUN_DIR!, { recursive: true });
    const ajeno = spawn("sleep", ["60"], { stdio: "ignore" });
    expect(ajeno.pid).toBeDefined();
    pidsExternos.push(ajeno.pid!);
    writeFileSync(path.join(entorno.MCG_RUN_DIR!, "gateway.pid"), String(ajeno.pid));

    const r = ctl(["stop"]);
    expect(r.status).toBe(0);
    expect(vivo(ajeno.pid!)).toBe(true);
  });

  it("status sin arrancar informa de parado", () => {
    const r = ctl(["status"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/parado/);
  });
});

describe("gateway-control.sh: no duplica un gateway que corre sin lock", () => {
  it("start se niega si hay un src/index.ts de este repo sin lock (p. ej. lanzado por la app web antes del lock)", () => {
    const gw = path.join(entorno.MCG_ROOT!, "apps", "gateway-baileys");
    mkdirSync(gw, { recursive: true });
    const externo = spawn("bash", ["-c", 'exec -a "node src/index.ts" sleep 60'], { cwd: gw, stdio: "ignore" });
    if (externo.pid !== undefined) pidsExternos.push(externo.pid);
    spawnSync("sleep", ["0.5"]);

    const r = ctl(["start"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/sin lock/);
    expect(pidArchivo()).toBeNull();
    expect(logCtl().some((l) => l.includes("accion=start") && l.includes("resultado=fallo"))).toBe(true);
  });
});

describe("gateway-control.sh: el gateway se desacopla de quien lo lanza", () => {
  const esperar = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it("stdout y stderr van a gateway.log, y matar al proceso que lo lanzó no corta el log", async () => {
    const cmd = "echo salida-stdout; echo salida-stderr 1>&2; while true; do echo tick; sleep 0.1; done";
    // El padre hace de la app web: lanza start en su propio grupo y sigue vivo hasta que lo matamos.
    const padre = spawn("bash", ["-c", `bash "${SCRIPT}" start; sleep 60`], {
      env: { ...entorno, MCG_GATEWAY_START_CMD: cmd },
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const log = path.join(entorno.MCG_STATE_DIR!, "gateway.log");
    for (let i = 0; i < 100; i++) {
      if (pidArchivo() !== null && existsSync(log) && readFileSync(log, "utf8").includes("tick")) break;
      await esperar(100);
    }
    const gateway = pidArchivo();
    expect(gateway).not.toBeNull();
    expect(readFileSync(log, "utf8")).toContain("salida-stdout");
    expect(readFileSync(log, "utf8")).toContain("salida-stderr");

    // Matar al proceso que lo lanzó (y su grupo). El gateway no debe morir ni dejar de escribir.
    process.kill(-padre.pid!, "SIGKILL");
    await esperar(300);
    const antes = readFileSync(log, "utf8").length;
    await esperar(600);
    expect(ctl(["status"]).stdout).toMatch(/en marcha/);
    expect(readFileSync(log, "utf8").length).toBeGreaterThan(antes);
    expect(vivo(gateway!)).toBe(true);
  });
});
