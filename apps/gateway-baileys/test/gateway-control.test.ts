import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RawCaptureSession } from "../src/raw-capture-session";

/*
 * Pruebas de scripts/gateway-control.sh con un comando de arranque inocuo (sleep). No toca el gateway real: el
 * lock, el pidfile y los logs viven en una carpeta temporal bajo ~/.cache/mcg-work.
 */
const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "gateway-control.sh");
const WORK = path.join(homedir(), ".cache", "mcg-work");

let base: string;
let entorno: Record<string, string>;
const pidsExternos: number[] = [];
let tokenPrueba: string;

beforeEach(() => {
  mkdirSync(WORK, { recursive: true });
  base = mkdtempSync(path.join(WORK, "gateway-control-"));
  mkdirSync(path.join(base, "root"), { recursive: true });
  // Token de control (D47) en la carpeta de datos temporal del gateway de esta prueba. No es un token real.
  tokenPrueba = randomBytes(32).toString("base64url");
  const dataDir = path.join(base, "root", "apps", "gateway-baileys", "data");
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(path.join(dataDir, "control-token"), tokenPrueba);
  chmodSync(path.join(dataDir, "control-token"), 0o600);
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
  // La copia fría deja directorios en 0555: se devuelve permiso de escritura solo dentro de la carpeta temporal.
  spawnSync("chmod", ["-R", "u+w", base]);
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
    // Arranca y para procesos reales con esperas de hasta varios segundos: el límite por defecto (5 s) no basta
    // cuando el host está cargado (la prueba pasó sola y falló en la suite completa con 5 000 ms).
  }, 30_000);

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

/* Helpers de las pruebas de takeover y capture-close. */
const pausa = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function esperarHasta(condicion: () => boolean, ms = 3000): Promise<void> {
  const limite = Date.now() + ms;
  while (!condicion()) {
    if (Date.now() > limite) throw new Error("tiempo agotado esperando una condición");
    await pausa(20);
  }
}

/** Vivo y sin ser zombi (un hijo muerto sin reap sigue respondiendo a kill -0). */
function vivoNoZombi(pid: number): boolean {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.split(") ")[1]?.charAt(0) !== "Z";
  } catch {
    return false;
  }
}

/** Proceso de prueba con la misma línea de comando y directorio que el gateway (inocuo: un sleep). */
function procesoFalso(cwd: string, script: string): number {
  mkdirSync(cwd, { recursive: true });
  const hijo = spawn("bash", ["-c", script], { cwd, stdio: "ignore" });
  if (hijo.pid === undefined) throw new Error("no se pudo lanzar el proceso de prueba");
  pidsExternos.push(hijo.pid);
  return hijo.pid;
}

describe("gateway-control.sh: takeover de un gateway antiguo", () => {
  const gw = () => path.join(entorno.MCG_ROOT!, "apps", "gateway-baileys");

  it("takeover exige MCG_OPERATOR y un pid numérico", () => {
    expect(ctl(["takeover", "123"], { MCG_OPERATOR: undefined }).status).toBe(2);
    expect(ctl(["takeover", "abc"]).status).toBe(2);
  });

  it("takeover no toca un proceso de este directorio que no tiene la línea de comando del gateway", async () => {
    const ajeno = procesoFalso(gw(), 'exec -a "sleep 60" sleep 60');
    await pausa(300);
    const r = ctl(["takeover", String(ajeno)]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/No tomo/);
    expect(vivoNoZombi(ajeno)).toBe(true);
    expect(pidArchivo()).toBeNull();
  });

  it("takeover no toca un proceso con la línea de comando del gateway pero fuera de este repo", async () => {
    const ajeno = procesoFalso(path.join(base, "otro-repo"), 'exec -a "node src/index.ts" sleep 60');
    await pausa(300);
    const r = ctl(["takeover", String(ajeno)]);
    expect(r.status).toBe(1);
    expect(vivoNoZombi(ajeno)).toBe(true);
    expect(pidArchivo()).toBeNull();
    expect(logCtl().some((l) => l.includes("accion=takeover") && l.includes("resultado=rechazado"))).toBe(true);
  });

  it("takeover manda SIGTERM, espera a que el proceso salga y solo entonces arranca bajo lock", async () => {
    const antiguo = procesoFalso(gw(), 'exec -a "node src/index.ts" sleep 60');
    await pausa(300);
    const r = ctl(["takeover", String(antiguo)], { MCG_OPERATOR: "operador-takeover" });
    expect(r.status).toBe(0);
    expect(vivoNoZombi(antiguo)).toBe(false);
    expect(pidArchivo()).not.toBeNull();
    expect(vivoNoZombi(pidArchivo()!)).toBe(true);
    expect(ctl(["status"]).stdout).toMatch(/en marcha/);
    const lineas = logCtl();
    expect(lineas.some((l) => l.includes("accion=takeover") && l.includes("operador=operador-takeover") && l.includes("resultado=ok"))).toBe(true);
    expect(lineas.some((l) => l.includes("accion=start") && l.includes("resultado=ok"))).toBe(true);
  });

  it("takeover no fuerza: si el proceso ignora SIGTERM, no mata ni arranca otro gateway", async () => {
    const terco = procesoFalso(gw(), 'trap "" TERM; exec -a "node src/index.ts" sleep 60');
    await pausa(300);
    const r = ctl(["takeover", String(terco)], { MCG_TAKEOVER_TIMEOUT: "1" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/no terminó/);
    expect(vivoNoZombi(terco)).toBe(true);
    expect(pidArchivo()).toBeNull();
    expect(logCtl().some((l) => l.includes("accion=takeover") && l.includes("resultado=fallo"))).toBe(true);
  });
});

describe("gateway-control.sh: capture-close", () => {
  const silencio = { info: () => undefined, warn: () => undefined, error: () => undefined };
  const JID = "34600111222@s.whatsapp.net";

  /** Lanza capture-close sin bloquear el bucle de eventos: aquí corre la sesión real que lo atiende. */
  function cierreAsincrono(extra: Record<string, string>): Promise<{ code: number | null; stdout: string; stderr: string }> {
    return new Promise((resolve) => {
      const hijo = spawn("bash", [SCRIPT, "capture-close"], {
        env: { ...entorno, MCG_CAPTURE_CLOSE_TIMEOUT: "20", ...extra },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      hijo.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
      hijo.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
      hijo.on("close", (code) => resolve({ code, stdout, stderr }));
    });
  }

  it("exige MCG_OPERATOR", () => {
    expect(ctl(["capture-close"], { MCG_OPERATOR: undefined }).status).toBe(2);
  });

  it("sin gateway en marcha se rechaza y queda registrado", () => {
    const r = ctl(["capture-close"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/no está en marcha/);
    expect(logCtl().some((l) => l.includes("accion=capture-close") && l.includes("resultado=rechazado"))).toBe(true);
  });

  it("con el gateway en marcha, sella la captura en curso, deja copia fría verificada y registra al operador", async () => {
    expect(ctl(["start"]).status).toBe(0);
    const capturas = path.join(base, "captures");
    const fria = path.join(base, "cold");
    const sesion = new RawCaptureSession({
      sessionId: "gw-cierre",
      env: { MCG_CAPTURE_DIR: capturas, MCG_CAPTURE_COLD_DIR: fria },
      logger: silencio,
      repoRoot: path.join(base, "root"),
      pollMs: 20,
    });
    try {
      const socket = new EventEmitter();
      sesion.onSocket(socket, {});
      socket.emit("connection.update", { qr: "1" });
      socket.emit("creds.update", { me: { id: `${JID.split("@")[0]}:1@s.whatsapp.net` } });
      socket.emit("messaging-history.set", { chats: [{ id: JID }], messages: [], isLatest: true });
      await esperarHasta(() => sesion.state === "capturing");

      const r = await cierreAsincrono({ MCG_OPERATOR: "operador-cierre", MCG_CAPTURE_DIR: capturas });
      expect(r.code).toBe(0);
      expect(r.stdout).toContain('"estado":"sellada"');
      expect(sesion.state).toBe("done");

      const [nombre] = readdirSync(capturas);
      const manifiesto = JSON.parse(readFileSync(path.join(capturas, nombre!, "manifest.json"), "utf8")) as Record<string, unknown>;
      expect(manifiesto).toMatchObject({ status: "complete", closedBy: "operador-cierre", totalRecords: 3 });
      const copia = path.join(fria, nombre!, "eventos.jsonl");
      expect(existsSync(copia)).toBe(true);
      expect(statSync(copia).mode & 0o777).toBe(0o444);
      expect(
        logCtl().some((l) => l.includes("accion=capture-close") && l.includes("operador=operador-cierre") && l.includes("resultado=ok")),
      ).toBe(true);
    } finally {
      await sesion.close();
    }
  });

  it("sin captura en curso, la sesión responde sin_captura y el script sale con error", async () => {
    expect(ctl(["start"]).status).toBe(0);
    const capturas = path.join(base, "captures");
    mkdirSync(capturas, { recursive: true });
    const sesion = new RawCaptureSession({
      sessionId: "gw-vacio",
      env: { MCG_CAPTURE_DIR: capturas, MCG_CAPTURE_COLD_DIR: path.join(base, "cold") },
      logger: silencio,
      repoRoot: path.join(base, "root"),
      pollMs: 20,
    });
    try {
      const r = await cierreAsincrono({ MCG_CAPTURE_DIR: capturas });
      expect(r.code).toBe(1);
      expect(r.stdout).toContain('"estado":"sin_captura"');
    } finally {
      await sesion.close();
    }
  });

  it("si nadie atiende la petición, sale con error al cabo del plazo (no se queda colgado)", async () => {
    expect(ctl(["start"]).status).toBe(0);
    const capturas = path.join(base, "captures");
    mkdirSync(capturas, { recursive: true });
    const r = await cierreAsincrono({ MCG_CAPTURE_DIR: capturas, MCG_CAPTURE_CLOSE_TIMEOUT: "1" });
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/no respondió/);
  });
});

describe("gateway-control.sh: takeover de un gateway gestionado (lock tomado)", () => {
  it("con el lock tomado, takeover señaliza el grupo del gateway (incluido su hijo), espera y arranca de nuevo", async () => {
    const hijoFile = path.join(base, "hijo.pid");
    // El gateway real es un envoltorio con un hijo (pnpm -> node): aquí, un bash con un sleep hijo en su mismo grupo.
    const cmd = `sleep 300 & echo $! > '${hijoFile}'; wait`;
    expect(ctl(["start"], { MCG_GATEWAY_START_CMD: cmd }).status).toBe(0);
    await esperarHasta(() => existsSync(hijoFile) && readFileSync(hijoFile, "utf8").trim() !== "", 5000);
    const gestorViejo = pidArchivo()!;
    const hijoViejo = Number(readFileSync(hijoFile, "utf8").trim());
    expect(vivoNoZombi(hijoViejo)).toBe(true);

    // Se pasa el hijo, no el pidfile: el gateway se reconoce por su grupo de procesos.
    const r = ctl(["takeover", String(hijoViejo)], { MCG_OPERATOR: "operador-grupo", MCG_GATEWAY_START_CMD: cmd });
    expect(r.status).toBe(0);
    expect(vivoNoZombi(hijoViejo)).toBe(false);
    expect(vivoNoZombi(gestorViejo)).toBe(false);
    expect(pidArchivo()).not.toBe(gestorViejo);
    expect(vivoNoZombi(pidArchivo()!)).toBe(true);
    expect(ctl(["status"]).stdout).toMatch(/en marcha/);
    const lineas = logCtl();
    expect(lineas.some((l) => l.includes("accion=takeover") && l.includes("operador=operador-grupo") && l.includes("resultado=ok"))).toBe(true);
    expect(lineas.some((l) => l.includes("accion=start") && l.includes("resultado=ok"))).toBe(true);
  });

  it("con el lock tomado, takeover rechaza un proceso que no es del grupo del gateway y no toca nada", async () => {
    expect(ctl(["start"]).status).toBe(0);
    const gestor = pidArchivo()!;
    const ajeno = procesoFalso(path.join(base, "otro-repo"), 'exec -a "node src/index.ts" sleep 60');
    await pausa(300);

    const r = ctl(["takeover", String(ajeno)], { MCG_OPERATOR: "operador-ajeno" });
    expect(r.status).toBe(1);
    expect(vivoNoZombi(ajeno)).toBe(true);
    expect(vivoNoZombi(gestor)).toBe(true);
    expect(pidArchivo()).toBe(gestor);
    expect(logCtl().some((l) => l.includes("accion=takeover") && l.includes("resultado=rechazado"))).toBe(true);
  });
});

describe("gateway-control.sh: token de control desde data/control-token (D47)", () => {
  beforeEach(() => {
    // HOME temporal: el script no debe depender de la configuración ni de la carpeta del usuario real.
    const home = path.join(base, "home");
    mkdirSync(home, { recursive: true });
    entorno.HOME = home;
  });
  const rutaToken = () => path.join(entorno.MCG_ROOT!, "apps", "gateway-baileys", "data", "control-token");
  const exportado = () => path.join(base, "exportado.txt");
  const leerLog = (nombre: string): string => {
    const ruta = path.join(entorno.MCG_STATE_DIR!, nombre);
    return existsSync(ruta) ? readFileSync(ruta, "utf8") : "";
  };
  /** Arranque de prueba que deja en un fichero lo que ve el gateway en GATEWAY_CONTROL_TOKEN, y luego duerme. */
  const cmdExporta = () => `printf '%s' "$GATEWAY_CONTROL_TOKEN" > '${exportado()}'; exec sleep 300`;
  /** Igual, pero sale al terminar: para `run`, que ejecuta el comando de arranque en primer plano. */
  const cmdExportaYSale = () => `printf '%s' "$GATEWAY_CONTROL_TOKEN" > '${exportado()}'`;
  /** Líneas del log de control de creación del token (accion=token-init). */
  const lineasToken = () => logCtl().filter((l) => l.includes("accion=token-init"));
  // Root se salta las pruebas de permisos: puede leer carpetas sin permiso y no se puede simular el caso.
  const esRoot = typeof process.getuid === "function" && process.getuid() === 0;

  it("start exporta GATEWAY_CONTROL_TOKEN desde el fichero y no lo imprime en ninguna salida", async () => {
    const r = ctl(["start"], { MCG_GATEWAY_START_CMD: cmdExporta() });
    expect(r.status).toBe(0);
    await esperarHasta(() => existsSync(exportado()) && readFileSync(exportado(), "utf8").length > 0);
    expect(readFileSync(exportado(), "utf8")).toBe(tokenPrueba);
    expect([r.stdout, r.stderr, leerLog("gateway.log"), leerLog("gateway-control.log")].join("\n")).not.toContain(tokenPrueba);
  });

  it("si GATEWAY_CONTROL_TOKEN ya está definida se respeta, y el aviso de que no coincide no muestra valores", async () => {
    const otra = "e".repeat(40);
    const r = ctl(["start"], { MCG_GATEWAY_START_CMD: cmdExporta(), GATEWAY_CONTROL_TOKEN: otra });
    expect(r.status).toBe(0);
    await esperarHasta(() => existsSync(exportado()) && readFileSync(exportado(), "utf8").length > 0);
    expect(readFileSync(exportado(), "utf8")).toBe(otra);
    const log = leerLog("gateway.log");
    expect(log).toMatch(/no coincide/);
    expect(log).not.toContain(otra);
    expect(log).not.toContain(tokenPrueba);
  });

  it("start sin fichero crea el token (0600, 32 caracteres o más), arranca con él y no lo imprime", async () => {
    rmSync(rutaToken());
    const r = ctl(["start"], { MCG_GATEWAY_START_CMD: cmdExporta() });
    expect(r.status).toBe(0);
    expect(vivo(pidArchivo()!)).toBe(true);
    const creado = readFileSync(rutaToken(), "utf8");
    expect(statSync(rutaToken()).mode & 0o777).toBe(0o600);
    expect(creado.length).toBeGreaterThanOrEqual(32);
    await esperarHasta(() => existsSync(exportado()) && readFileSync(exportado(), "utf8").length > 0);
    expect(readFileSync(exportado(), "utf8")).toBe(creado);
    expect([r.stdout, r.stderr, leerLog("gateway.log"), leerLog("gateway-control.log")].join("\n")).not.toContain(creado);
    expect(lineasToken()).toHaveLength(1);
    expect(lineasToken()[0]).toMatch(/resultado=ok.*estado=creado desde=start/);
  }, 15_000);

  it("una segunda llamada a start no cambia el token ya creado", () => {
    rmSync(rutaToken());
    expect(ctl(["start"], { MCG_GATEWAY_START_CMD: cmdExporta() }).status).toBe(0);
    const primero = readFileSync(rutaToken(), "utf8");
    expect(ctl(["stop"]).status).toBe(0);
    expect(ctl(["start"], { MCG_GATEWAY_START_CMD: cmdExporta() }).status).toBe(0);
    expect(readFileSync(rutaToken(), "utf8")).toBe(primero);
    expect(lineasToken()).toHaveLength(1);
  }, 15_000);

  it("run sin fichero crea el token y arranca con él", () => {
    rmSync(rutaToken());
    const r = ctl(["run"], { MCG_GATEWAY_START_CMD: cmdExportaYSale() });
    expect(r.status).toBe(0);
    const creado = readFileSync(rutaToken(), "utf8");
    expect(statSync(rutaToken()).mode & 0o777).toBe(0o600);
    expect(creado.length).toBeGreaterThanOrEqual(32);
    expect(readFileSync(exportado(), "utf8")).toBe(creado);
    expect(r.stdout + r.stderr).not.toContain(creado);
    expect(lineasToken().some((l) => l.includes("estado=creado desde=run"))).toBe(true);
  });

  it("run con un token existente no utilizable se niega y no ejecuta el arranque", () => {
    chmodSync(rutaToken(), 0o644);
    const r = ctl(["run"], { MCG_GATEWAY_START_CMD: cmdExportaYSale() });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/permisos/);
    expect(pidArchivo()).toBeNull();
    expect(existsSync(exportado())).toBe(false);
  });

  it("permisos distintos de 0600: no arranca, lo dice, no muestra el token y no corrige el fichero", () => {
    chmodSync(rutaToken(), 0o644);
    const r = ctl(["start"], { MCG_GATEWAY_START_CMD: "true" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/permisos/);
    expect(r.stdout + r.stderr).not.toContain(tokenPrueba);
    expect(pidArchivo()).toBeNull();
    expect(statSync(rutaToken()).mode & 0o777).toBe(0o644);
    expect(readFileSync(rutaToken(), "utf8")).toBe(tokenPrueba);
  });

  it("token de menos de 32 caracteres: no arranca, lo dice y no lo sustituye", () => {
    writeFileSync(rutaToken(), "x".repeat(31));
    chmodSync(rutaToken(), 0o600);
    const r = ctl(["start"], { MCG_GATEWAY_START_CMD: "true" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/32 caracteres/);
    expect(pidArchivo()).toBeNull();
    expect(readFileSync(rutaToken(), "utf8")).toBe("x".repeat(31));
  });

  it("restart sin fichero crea el token nuevo y reinicia el gateway con él", async () => {
    expect(ctl(["start"], { MCG_GATEWAY_START_CMD: cmdExporta() }).status).toBe(0);
    const anterior = pidArchivo()!;
    const tokenAnterior = readFileSync(rutaToken(), "utf8");
    rmSync(rutaToken());
    const r = ctl(["restart"], { MCG_OPERATOR: "operador-reinicio", MCG_GATEWAY_START_CMD: cmdExporta() });
    expect(r.status).toBe(0);
    expect(vivo(anterior)).toBe(false);
    expect(pidArchivo()).not.toBe(anterior);
    expect(vivo(pidArchivo()!)).toBe(true);
    const creado = readFileSync(rutaToken(), "utf8");
    expect(creado).not.toBe(tokenAnterior);
    expect(statSync(rutaToken()).mode & 0o777).toBe(0o600);
    expect(creado.length).toBeGreaterThanOrEqual(32);
    await esperarHasta(() => existsSync(exportado()) && readFileSync(exportado(), "utf8") === creado);
    expect(lineasToken().some((l) => l.includes("estado=creado desde=restart"))).toBe(true);
  }, 15_000);

  it("restart con un token existente no utilizable no para el gateway ni lo corrige", () => {
    expect(ctl(["start"]).status).toBe(0);
    const pid = pidArchivo()!;
    chmodSync(rutaToken(), 0o644);
    const r = ctl(["restart"], { MCG_OPERATOR: "operador-token" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/permisos/);
    expect(vivo(pid)).toBe(true);
    expect(pidArchivo()).toBe(pid);
    expect(statSync(rutaToken()).mode & 0o777).toBe(0o644);
    expect(readFileSync(rutaToken(), "utf8")).toBe(tokenPrueba);
  });

  it("takeover sin fichero crea el token y toma el control del proceso antiguo", async () => {
    rmSync(rutaToken());
    const antiguo = procesoFalso(path.join(entorno.MCG_ROOT!, "apps", "gateway-baileys"), 'exec -a "node src/index.ts" sleep 60');
    await pausa(300);
    const r = ctl(["takeover", String(antiguo)], { MCG_OPERATOR: "operador-takeover", MCG_GATEWAY_START_CMD: cmdExporta() });
    expect(r.status).toBe(0);
    expect(vivoNoZombi(antiguo)).toBe(false);
    expect(vivoNoZombi(pidArchivo()!)).toBe(true);
    const creado = readFileSync(rutaToken(), "utf8");
    expect(statSync(rutaToken()).mode & 0o777).toBe(0o600);
    expect(creado.length).toBeGreaterThanOrEqual(32);
    expect(lineasToken().some((l) => l.includes("estado=creado desde=takeover"))).toBe(true);
  }, 15_000);

  it("takeover con un token existente no utilizable no señaliza el proceso antiguo", async () => {
    chmodSync(rutaToken(), 0o644);
    const antiguo = procesoFalso(path.join(entorno.MCG_ROOT!, "apps", "gateway-baileys"), 'exec -a "node src/index.ts" sleep 60');
    await pausa(300);
    const r = ctl(["takeover", String(antiguo)]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/permisos/);
    expect(vivoNoZombi(antiguo)).toBe(true);
    expect(statSync(rutaToken()).mode & 0o777).toBe(0o644);
  });

  it("start no sustituye un enlace simbólico en lugar del token: se niega y lo deja como está", () => {
    const destino = path.join(base, "destino-ajeno");
    writeFileSync(destino, tokenPrueba);
    chmodSync(destino, 0o600);
    rmSync(rutaToken());
    symlinkSync(destino, rutaToken());
    const r = ctl(["start"], { MCG_GATEWAY_START_CMD: "true" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/no es un fichero normal/);
    expect(lstatSync(rutaToken()).isSymbolicLink()).toBe(true);
    expect(readFileSync(destino, "utf8")).toBe(tokenPrueba);
    expect(pidArchivo()).toBeNull();
  });

  it.skipIf(esRoot)("start no arranca si la carpeta de datos no permite leer el token (ilegible) y no cambia nada", () => {
    const dataDir = path.join(entorno.MCG_ROOT!, "apps", "gateway-baileys", "data");
    chmodSync(dataDir, 0o000);
    try {
      const r = ctl(["start"], { MCG_GATEWAY_START_CMD: "true" });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/No se pudo leer o crear el token de control/);
      expect(pidArchivo()).toBeNull();
    } finally {
      chmodSync(dataDir, 0o700);
    }
    expect(readFileSync(rutaToken(), "utf8")).toBe(tokenPrueba);
  });

  it("token-init crea el fichero una vez, con 0600, y no imprime el token", () => {
    rmSync(rutaToken());
    const r = ctl(["token-init"]);
    expect(r.status).toBe(0);
    expect(statSync(rutaToken()).mode & 0o777).toBe(0o600);
    const creado = readFileSync(rutaToken(), "utf8");
    expect(creado.length).toBeGreaterThanOrEqual(32);
    expect(r.stdout + r.stderr).not.toContain(creado);
    const segunda = ctl(["token-init"]);
    expect(segunda.status).toBe(0);
    expect(segunda.stdout).toMatch(/existente/);
    expect(readFileSync(rutaToken(), "utf8")).toBe(creado);
  });

  it("token-init exige MCG_OPERATOR", () => {
    expect(ctl(["token-init"], { MCG_OPERATOR: undefined }).status).toBe(2);
  });
});

describe("gateway-control.sh: puerto del gateway (MCG_GATEWAY_PORT, perfil de prueba)", () => {
  // El comando de arranque de prueba deja en MCG_RUN_DIR el valor de PORT que ve el gateway, y después sigue vivo.
  const CMD_PUERTO = 'echo "PORT=${PORT:-sin}" > "$MCG_RUN_DIR/puerto.txt"; exec sleep 300';
  const archivoPuerto = () => path.join(entorno.MCG_RUN_DIR!, "puerto.txt");

  async function leerPuerto(): Promise<string> {
    const fin = Date.now() + 5000;
    while (Date.now() < fin) {
      if (existsSync(archivoPuerto())) return readFileSync(archivoPuerto(), "utf8");
      await new Promise((r) => setTimeout(r, 50));
    }
    return "";
  }

  it("con MCG_GATEWAY_PORT válido, el gateway recibe ese puerto como PORT", async () => {
    const r = ctl(["start"], { MCG_GATEWAY_START_CMD: CMD_PUERTO, MCG_GATEWAY_PORT: "8091" });
    expect(r.status, r.stderr).toBe(0);
    expect(await leerPuerto()).toContain("PORT=8091");
  });

  it("sin MCG_GATEWAY_PORT el script no fija PORT: el gateway usa su defecto, 8080", async () => {
    const r = ctl(["start"], { MCG_GATEWAY_START_CMD: CMD_PUERTO, MCG_GATEWAY_PORT: undefined });
    expect(r.status, r.stderr).toBe(0);
    expect(await leerPuerto()).toContain("PORT=sin");
  });

  it("un MCG_GATEWAY_PORT no válido no arranca el gateway", () => {
    const r = ctl(["start"], { MCG_GATEWAY_START_CMD: CMD_PUERTO, MCG_GATEWAY_PORT: "abc" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("MCG_GATEWAY_PORT no es un puerto válido");
    expect(existsSync(archivoPuerto())).toBe(false);
    expect(pidArchivo()).toBeNull();
  });
});
