import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { decideSetupAccess, signGate, tokenMatches, verifyGate } from "../../src/app/setup/access";
import { SetupAttemptLimiter } from "../../src/app/setup/attempts";
import { checkLevel0, holderStepStatus, HOLDER_STEPS } from "../../src/app/setup/instance-check";

/* E12 · asistente de instalación (pnpm setup:instance). Las pruebas de extremo a extremo usan un
   directorio temporal FUERA del repositorio y valores de prueba obviamente falsos. */

const REPO = path.resolve(__dirname, "../../../..");

const LIVE_MISSING_WITHOUT_INNGEST_ABLY = [
  "ABLY_API_KEY",
  "ABLY_PUBLIC_KEY",
  "ABLY_SECRET",
  "INNGEST_EVENT_KEY",
  "INNGEST_SIGNING_KEY",
];

// Valores de prueba obviamente falsos (dominio .invalid, cadenas "falsa"/"falso").
const FAKE_DATABASE_URL = "postgres://usuario-falso:clave-falsa@host-falso.invalid/base-falsa?sslmode=require";
const FAKE_APP_URL = "https://instancia-falsa.invalid";
const FAKE_FULL_EXTRA = [
  "INNGEST_SIGNING_KEY=firma-falsa-no-real",
  "INNGEST_EVENT_KEY=evento-falso-no-real",
  "ABLY_API_KEY=ably-falsa-no-real",
  "ABLY_PUBLIC_KEY=ably-publica-falsa",
  "ABLY_SECRET=ably-secreta-falsa",
];

function missingNames(output: string): string[] {
  return output
    .split("\n")
    .map((line) => /^ {2}- ([A-Z0-9_]+): (falta|no válida)/.exec(line))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => m[1]!)
    .sort();
}

function runSetup(dir: string, args: string[], stdin = ""): { status: number | null; output: string } {
  const result = spawnSync("pnpm", ["setup:instance", "--dir", dir, ...args], {
    cwd: REPO,
    input: stdin,
    encoding: "utf8",
    env: { ...process.env },
    timeout: 120_000,
  });
  return { status: result.status, output: `${result.stdout}\n${result.stderr}` };
}

test.describe("E12 · comprobación de nivel 0 (env.ts)", () => {
  test("con variables incompletas lista exactamente lo que falta", () => {
    const result = checkLevel0({
      DATABASE_URL: FAKE_DATABASE_URL,
      ENCRYPTION_MASTER_KEY: Buffer.alloc(32, 7).toString("base64"),
      AUTH_SECRET: "secreto-falso",
      APP_URL: FAKE_APP_URL,
    });
    expect(result.ok).toBe(false);
    expect(result.issues.map((i) => i.name).sort()).toEqual(LIVE_MISSING_WITHOUT_INNGEST_ABLY);
    expect(result.issues.every((i) => i.kind === "missing")).toBe(true);
  });

  test("sin ninguna variable, faltan todas las de live incluida APP_URL", () => {
    const result = checkLevel0({});
    expect(result.issues.map((i) => i.name).sort()).toEqual(
      ["APP_URL", "AUTH_SECRET", "DATABASE_URL", "ENCRYPTION_MASTER_KEY", ...LIVE_MISSING_WITHOUT_INNGEST_ABLY].sort(),
    );
  });

  test("con valores de prueba completos pasa la validación", () => {
    const result = checkLevel0({
      DATABASE_URL: FAKE_DATABASE_URL,
      ENCRYPTION_MASTER_KEY: Buffer.alloc(32, 7).toString("base64"),
      AUTH_SECRET: "secreto-falso",
      APP_URL: FAKE_APP_URL,
      INNGEST_SIGNING_KEY: "firma-falsa",
      INNGEST_EVENT_KEY: "evento-falso",
      ABLY_API_KEY: "ably-falsa",
      ABLY_PUBLIC_KEY: "ably-publica-falsa",
      ABLY_SECRET: "ably-secreta-falsa",
    });
    expect(result.issues).toEqual([]);
    expect(result.ok).toBe(true);
  });

  test("valores presentes pero mal formados se reportan como no válidos, sin mostrar el valor", () => {
    const result = checkLevel0({
      DATABASE_URL: "mysql://falso",
      ENCRYPTION_MASTER_KEY: "clave-corta-falsa",
      AUTH_SECRET: "secreto-falso",
      APP_URL: "http://no-https.invalid",
      INNGEST_SIGNING_KEY: "firma-falsa",
      INNGEST_EVENT_KEY: "evento-falso",
      ABLY_API_KEY: "ably-falsa",
      ABLY_PUBLIC_KEY: "ably-publica-falsa",
      ABLY_SECRET: "ably-secreta-falsa",
    });
    const byName = Object.fromEntries(result.issues.map((i) => [i.name, i]));
    expect(Object.keys(byName).sort()).toEqual(["APP_URL", "DATABASE_URL", "ENCRYPTION_MASTER_KEY"]);
    expect(byName.APP_URL!.kind).toBe("invalid");
    expect(JSON.stringify(result.issues)).not.toContain("clave-corta-falsa");
  });

  test("el estado de los pasos del titular sigue a las variables", () => {
    const neon = HOLDER_STEPS.find((s) => s.id === "neon")!;
    expect(holderStepStatus(neon, { DATABASE_URL: FAKE_DATABASE_URL }, [])).toBe("listo");
    expect(holderStepStatus(neon, {}, [{ name: "DATABASE_URL", kind: "missing", detail: "falta" }])).toBe("pendiente");
    const vercel = HOLDER_STEPS.find((s) => s.id === "vercel")!;
    expect(holderStepStatus(vercel, {}, [])).toBe("manual");
  });
});

test.describe("E12 · acceso a /setup", () => {
  test("fuera de producción la página es libre", () => {
    expect(decideSetupAccess({ NODE_ENV: "development" }, false)).toBe("allowed");
    expect(decideSetupAccess({ NODE_ENV: "test" }, false)).toBe("allowed");
  });

  test("en producción sin SETUP_TOKEN la página no existe", () => {
    expect(decideSetupAccess({ NODE_ENV: "production" }, false)).toBe("not_found");
    expect(decideSetupAccess({ NODE_ENV: "production", SETUP_TOKEN: "" }, false)).toBe("not_found");
  });

  test("con SETUP_TOKEN el asistente exige la autorización (cookie firmada), también fuera de producción", () => {
    expect(decideSetupAccess({ NODE_ENV: "production", SETUP_TOKEN: "token-falso-de-prueba" }, false)).toBe("token_required");
    expect(decideSetupAccess({ NODE_ENV: "development", SETUP_TOKEN: "token-falso-de-prueba" }, false)).toBe("token_required");
    expect(decideSetupAccess({ NODE_ENV: "production", SETUP_TOKEN: "token-falso-de-prueba" }, true)).toBe("allowed");
  });

  test("el token se compara en tiempo constante y la cookie firmada caduca", () => {
    expect(tokenMatches("token-falso-de-prueba", "token-falso-de-prueba")).toBe(true);
    expect(tokenMatches("token-falso-de-prueba", "token-falso-de-pruebx")).toBe(false);
    expect(tokenMatches("token-falso-de-prueba", "corto")).toBe(false);

    const now = 1_000_000;
    const cookie = signGate("token-falso-de-prueba", now + 60_000);
    expect(verifyGate("token-falso-de-prueba", cookie, now)).toBe(true);
    expect(verifyGate("token-falso-de-prueba", cookie, now + 60_000)).toBe(false);
    expect(verifyGate("otro-token-falso-de-prueba", cookie, now)).toBe(false);
    const flipped = cookie.slice(0, -1) + (cookie.endsWith("0") ? "1" : "0");
    expect(verifyGate("token-falso-de-prueba", flipped, now)).toBe(false);
    expect(verifyGate("token-falso-de-prueba", undefined, now)).toBe(false);
  });

  test("como máximo 5 intentos del token por minuto", () => {
    const limiter = new SetupAttemptLimiter();
    const t0 = 5_000_000;
    for (let i = 0; i < 5; i++) expect(limiter.tryAttempt(t0 + i)).toBe(true);
    expect(limiter.tryAttempt(t0 + 10)).toBe(false);
    expect(limiter.tryAttempt(t0 + 59_999)).toBe(false);
    expect(limiter.tryAttempt(t0 + 60_000)).toBe(true);
  });
});

test.describe("E12 · pnpm setup:instance en un directorio temporal fuera del repositorio", () => {
  let dir: string;

  test.beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "setup-instance-"));
    expect(dir.startsWith(REPO)).toBe(false);
  });

  test.afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("flujo completo con variables incompletas: genera claves, guarda DATABASE_URL, lista lo que falta", () => {
    const { status, output } = runSetup(dir, [], `${FAKE_DATABASE_URL}\n${FAKE_APP_URL}\n`);
    expect(status).toBe(1);

    const envFile = path.join(dir, ".env.local");
    const written = readFileSync(envFile, "utf8");
    expect(statSync(envFile).mode & 0o777).toBe(0o600);
    expect(written).toMatch(/^ENCRYPTION_MASTER_KEY=.+$/m);
    expect(written).toMatch(/^AUTH_SECRET=.+$/m);
    expect(written).toMatch(/^SETUP_TOKEN=[0-9a-f]{64}$/m);
    expect(written).toContain(`DATABASE_URL=${FAKE_DATABASE_URL}`);

    expect(missingNames(output)).toEqual(LIVE_MISSING_WITHOUT_INNGEST_ABLY);
    // La salida nunca muestra valores: ni DATABASE_URL, ni claves completas.
    expect(output).not.toContain(FAKE_DATABASE_URL);
    for (const line of written.split("\n").filter((l) => /^(ENCRYPTION_MASTER_KEY|AUTH_SECRET|SETUP_TOKEN)=/.test(l))) {
      expect(output).not.toContain(line.slice(line.indexOf("=") + 1));
    }
    expect(output).toContain("Pasos del titular");
    expect(output).toContain("[pendiente] Servicio de tareas en segundo plano");
  });

  test("--check con variables incompletas devuelve error y la misma lista", () => {
    runSetup(dir, [], `${FAKE_DATABASE_URL}\n${FAKE_APP_URL}\n`);
    const { status, output } = runSetup(dir, ["--check"]);
    expect(status).toBe(1);
    expect(missingNames(output)).toEqual(LIVE_MISSING_WITHOUT_INNGEST_ABLY);
  });

  test("con todas las variables de prueba, --check pasa y no pide nada", () => {
    runSetup(dir, [], `${FAKE_DATABASE_URL}\n${FAKE_APP_URL}\n`);
    const envFile = path.join(dir, ".env.local");
    writeFileSync(envFile, readFileSync(envFile, "utf8") + FAKE_FULL_EXTRA.join("\n") + "\n", { mode: 0o600 });
    const { status, output } = runSetup(dir, ["--check"]);
    expect(status).toBe(0);
    expect(output).toContain("Nivel 0 válido");
    expect(missingNames(output)).toEqual([]);
  });

  test("una segunda ejecución no regenera claves existentes", () => {
    runSetup(dir, [], `${FAKE_DATABASE_URL}\n${FAKE_APP_URL}\n`);
    const before = readFileSync(path.join(dir, ".env.local"), "utf8");
    const { output } = runSetup(dir, [], "");
    expect(output).toContain("Claves ya presentes en .env.local: no se regeneran.");
    const after = readFileSync(path.join(dir, ".env.local"), "utf8");
    for (const name of ["ENCRYPTION_MASTER_KEY", "AUTH_SECRET", "SETUP_TOKEN", "DATABASE_URL", "APP_URL"]) {
      expect(after.match(new RegExp(`^${name}=.*$`, "m"))?.[0]).toBe(before.match(new RegExp(`^${name}=.*$`, "m"))?.[0]);
    }
  });

  test("--check sin .env.local indica que hay que ejecutar el asistente", () => {
    const { status, output } = runSetup(dir, ["--check"]);
    expect(status).toBe(1);
    expect(output).toContain("No existe .env.local");
  });
});
