import { spawn, type ChildProcess } from "node:child_process";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { lanzarGateway, pararGatewayOrdenado } from "./gateway-proceso";

/*
 * Pruebas del arranque y la parada a través de scripts/gateway-control.sh. Se usa un script de MENTIRA dentro de una
 * carpeta temporal: registra cada llamada (subcomando, operador, si el código va en argv o en el entorno) y responde
 * según un modo. No arranca ningún gateway real.
 *
 * El pid que responde el script falso es el de un proceso hijo que crea esta prueba, nunca un número fijo: si algún
 * cambio llegara a señalar ese pid, la señal caería en el hijo de la prueba y no en un proceso ajeno de la máquina.
 */

const CODIGO = "eyJ2IjoxLCJ1IjoiaHR0cDovL2xvY2FsaG9zdDo1MDI5OCJ9";
const BASE = path.join(os.homedir(), ".cache", "mcg-work", "pruebas-gateway-proceso");

let hijo: ChildProcess;
let pidHijo: number;

beforeAll(() => {
  hijo = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  const pid = hijo.pid;
  if (pid === undefined) throw new Error("la prueba no pudo crear su proceso hijo");
  pidHijo = pid;
});

afterAll(() => {
  hijo.kill("SIGTERM");
});

const SCRIPT_FALSO = `#!/usr/bin/env bash
# Script de prueba: no arranca ni para nada. Registra la llamada y responde según modo.txt. El pid es el de pid.txt.
DIR="$(cd -- "$(dirname -- "\${BASH_SOURCE[0]}")" && pwd)"
PID="$(cat "$DIR/pid.txt")"
echo "sub=$1 operador=\${MCG_OPERATOR:-} argumentos=$# argv0=$(basename "$0") codigo_entorno=\${GATEWAY_PAIRING_CODE:-} datos=\${GATEWAY_DATA_DIR:-}" >>"$DIR/llamadas.log"
MODO="$(cat "$DIR/modo.txt")"
case "$1:$MODO" in
  start:ok) echo "Gateway arrancado (pid $PID). Salida: /x/gateway.log"; exit 0 ;;
  start:ya) echo "Ya hay un gateway en marcha (pid $PID)." >&2; exit 1 ;;
  start:sin-lock) echo "No arranco: hay un gateway de este repo sin lock (pid $PID). Páralo antes; start no duplica el proceso." >&2; exit 1 ;;
  start:fallo) echo "No arranco: tiempo agotado esperando el lock." >&2; exit 1 ;;
  status:ya | status:ok) echo "Gateway en marcha (pid $PID, lock tomado)."; exit 0 ;;
  status:sin-lock) echo "Gateway parado (lock libre)."; echo "Aviso: gateway de este repo sin lock (lanzado fuera de gateway-control.sh): pid $PID"; exit 0 ;;
  status:*) echo "Gateway parado (lock libre)."; exit 0 ;;
  stop:ok) echo "Gateway parado (pid $PID)."; exit 0 ;;
  stop:vacio | stop:sin-lock) echo "Gateway parado (no estaba en marcha)."; exit 0 ;;
  stop:no-para) echo "El gateway (pid $PID) no terminó en 20 s." >&2; exit 1 ;;
  *) echo "modo de prueba desconocido: $MODO" >&2; exit 3 ;;
esac
`;

let repo: string;
let llamadas: string;

/** Crea una copia mínima del repo con el script de mentira, el modo de respuesta y el pid del hijo de la prueba. */
async function prepararRepo(modo: string): Promise<void> {
  await fs.mkdir(BASE, { recursive: true, mode: 0o700 });
  repo = await fs.mkdtemp(path.join(BASE, "repo-"));
  const scripts = path.join(repo, "apps", "gateway-baileys", "scripts");
  await fs.mkdir(scripts, { recursive: true });
  await fs.writeFile(path.join(scripts, "gateway-control.sh"), SCRIPT_FALSO, { mode: 0o755 });
  await fs.writeFile(path.join(scripts, "modo.txt"), modo);
  await fs.writeFile(path.join(scripts, "pid.txt"), String(pidHijo));
  llamadas = path.join(scripts, "llamadas.log");
}

async function leerLlamadas(): Promise<string[]> {
  try {
    return (await fs.readFile(llamadas, "utf8")).trim().split("\n").filter((l) => l.length > 0);
  } catch {
    return [];
  }
}

const ENTORNO_PRUEBA = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: os.homedir(), LANG: "C.UTF-8" };

describe("lanzarGateway (start por el script)", () => {
  afterEach(async () => {
    if (repo) await fs.rm(repo, { recursive: true, force: true });
  });

  it("ejecuta el script con start, operador app-web y el código solo en el entorno", async () => {
    await prepararRepo("ok");
    const resultado = await lanzarGateway({ repoDir: repo, appUrl: "http://localhost:50298", gatewayId: "gw-1", codigo: CODIGO });
    expect(resultado).toEqual({ ok: true, pid: pidHijo });
    const [linea] = await leerLlamadas();
    expect(linea).toContain("sub=start");
    expect(linea).toContain("operador=app-web");
    expect(linea).toContain("argumentos=1");
    expect(linea).toContain("argv0=gateway-control.sh");
    expect(linea).toContain(`codigo_entorno=${CODIGO}`);
    expect(linea).not.toContain("pnpm");
  });

  it("si el script dice que ya hay un gateway en marcha, lee status y sigue: no es un error", async () => {
    await prepararRepo("ya");
    const resultado = await lanzarGateway({ repoDir: repo, appUrl: "http://localhost:50298", gatewayId: "gw-1", codigo: CODIGO });
    expect(resultado).toEqual({ ok: true, pid: pidHijo });
    const lineas = await leerLlamadas();
    expect(lineas.map((l) => l.split(" ")[0])).toEqual(["sub=start", "sub=status"]);
  });

  it("con un gateway de este repo sin lock (legado) devuelve error con su pid y no lo mata", async () => {
    await prepararRepo("sin-lock");
    const resultado = await lanzarGateway({ repoDir: repo, appUrl: "http://localhost:50298", gatewayId: "gw-1", codigo: CODIGO });
    expect(resultado.ok).toBe(false);
    if (!resultado.ok) expect(resultado.error).toContain(`pid ${pidHijo}`);
    expect((await leerLlamadas()).some((l) => l.includes("sub=stop"))).toBe(false);
  });

  it("si el script falla sin gateway en marcha, devuelve su motivo legible", async () => {
    await prepararRepo("fallo");
    const resultado = await lanzarGateway({ repoDir: repo, appUrl: "http://localhost:50298", gatewayId: "gw-1", codigo: CODIGO });
    expect(resultado).toEqual({ ok: false, error: "No arranco: tiempo agotado esperando el lock." });
  });
});

describe("pararGatewayOrdenado (stop por el script)", () => {
  afterEach(async () => {
    if (repo) await fs.rm(repo, { recursive: true, force: true });
  });

  it("sin gateway en marcha responde ok con pid null y pasa por el script stop", async () => {
    await prepararRepo("vacio");
    expect(await pararGatewayOrdenado(repo, "prueba")).toEqual({ ok: true, pid: null });
    expect((await leerLlamadas())[0]).toContain("sub=stop");
  });

  it("para con el script y devuelve el pid parado", async () => {
    await prepararRepo("ok");
    expect(await pararGatewayOrdenado(repo, "prueba")).toEqual({ ok: true, pid: pidHijo });
  });

  it("si el script no consigue parar a tiempo, devuelve el error sin matar nada a mano", async () => {
    await prepararRepo("no-para");
    expect(await pararGatewayOrdenado(repo, "prueba")).toEqual({
      ok: false,
      error: "WhatsApp no se detuvo a tiempo. Espera un minuto y vuelve a intentarlo.",
    });
  });

  it("con un proceso legado sin lock no da la parada por completa y lo indica", async () => {
    await prepararRepo("sin-lock");
    const resultado = await pararGatewayOrdenado(repo, "prueba");
    expect(resultado.ok).toBe(false);
    if (!resultado.ok) expect(resultado.error).toContain(`pid ${pidHijo}`);
  });
});
