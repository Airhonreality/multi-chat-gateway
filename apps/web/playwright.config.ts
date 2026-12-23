import { defineConfig, devices } from "@playwright/test";
import { E2E_SERVERS, E2E_SETUP_DB_NAME, withDatabaseName } from "./tests/e2e/helpers";

/**
 * E2E contra DATA_MODE=mock. MOCK_SCENARIO se fija al arrancar cada servidor (un puerto por
 * escenario de datos). Los estados solo de interfaz (?ui=) usan el servidor base.
 */
const DATA_MODE_ENV = {
  DATA_MODE: "mock",
  CHANNEL_MODE: "simulated",
  APP_URL: E2E_SERVERS.base,
  // Sin esto, Next carga el SETUP_TOKEN de apps/web/.env.local en los servidores E2E y /setup pide token.
  SETUP_TOKEN: "",
};

/**
 * Postgres real para las pruebas live con sesión (auth-live-session.spec.ts). Solo si DATABASE_URL
 * está definida (p. ej. `docker compose up -d postgres`). El servidor usa la misma base; cada prueba
 * crea sus propios usuarios y organizaciones.
 */
const PG_URL = process.env.DATABASE_URL?.trim() || undefined;

/** Clave maestra de PRUEBA (32 bytes de "0123...f"). No es real: solo cifra datos de las pruebas E2E. */
const TEST_MASTER_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";

const LIVE_PG_ENV = {
  DATA_MODE: "live",
  DB_DRIVER: "postgres",
  APP_URL: E2E_SERVERS.livePg,
  DATABASE_URL: PG_URL ?? "",
  ENCRYPTION_MASTER_KEY: TEST_MASTER_KEY,
  AUTH_SECRET: "prueba-no-real-prueba-no-real-prueba",
  INNGEST_SIGNING_KEY: "prueba-no-real",
  INNGEST_EVENT_KEY: "prueba-no-real",
  ABLY_API_KEY: "prueba-no-real",
  ABLY_PUBLIC_KEY: "prueba-no-real",
  ABLY_SECRET: "prueba-no-real",
};

/**
 * Instalación desde cero (E13): base E2E_SETUP_DB_NAME, token de instalación de prueba y sondas de
 * secretos con doble (SECRET_PROBE_DOUBLE; no llega a ningún proveedor).
 */
const SETUP_PG_ENV = {
  DATA_MODE: "live",
  DB_DRIVER: "postgres",
  APP_URL: E2E_SERVERS.setupPg,
  DATABASE_URL: PG_URL ? withDatabaseName(PG_URL, E2E_SETUP_DB_NAME) : "",
  ENCRYPTION_MASTER_KEY: TEST_MASTER_KEY,
  AUTH_SECRET: "prueba-no-real-prueba-no-real-prueba",
  INNGEST_SIGNING_KEY: "prueba-no-real",
  INNGEST_EVENT_KEY: "prueba-no-real",
  ABLY_API_KEY: "prueba-no-real",
  ABLY_PUBLIC_KEY: "prueba-no-real",
  ABLY_SECRET: "prueba-no-real",
  SETUP_TOKEN: "token-de-prueba-e13-no-real-0123456789",
  SECRET_PROBE_DOUBLE: "1",
};

const SERVER_ENVS: Array<{ key: keyof typeof E2E_SERVERS; scenario: string | null; env?: Record<string, string> }> = [
  { key: "base", scenario: null },
  { key: "inboxVacia", scenario: "inbox-vacia" },
  { key: "envioFallido", scenario: "envio-fallido" },
  { key: "envioDesconocido", scenario: "envio-desconocido" },
  { key: "conflictoAutomode", scenario: "conflicto-automode" },
  { key: "ventanaCerrada", scenario: "ventana-cerrada" },
  { key: "capturaEnvioFallido", scenario: "envio-fallido" },
  { key: "capturaEnvioDesconocido", scenario: "envio-desconocido" },
  { key: "envioFallidoReintento", scenario: "envio-fallido" },
  // Subida local con firma: el cuerpo de un medio de 13 MB debe llegar completo (media-local-tamano.spec.ts).
  { key: "mediaLocal", scenario: null, env: { MEDIA_HMAC_SECRET: "prueba-no-real-media-hmac-secreto-0123456789" } },
  { key: "operador", scenario: null, env: { MOCK_SESSION_ROLE: "operador" } },
  { key: "livePg", scenario: null, env: LIVE_PG_ENV },
  { key: "setupPg", scenario: null, env: SETUP_PG_ENV },
  {
    key: "live",
    scenario: null,
    env: {
      DATA_MODE: "live",
      DB_DRIVER: "postgres",
      DATABASE_URL: "postgres://prueba-no-real/prueba",
      // Clave deliberadamente inválida: /setup debe listarla por nombre (setup-page.spec.ts).
      ENCRYPTION_MASTER_KEY: "prueba-no-real-prueba-no-real-prueba=",
      AUTH_SECRET: "prueba-no-real-prueba-no-real-prueba",
      INNGEST_SIGNING_KEY: "prueba-no-real",
      INNGEST_EVENT_KEY: "prueba-no-real",
      ABLY_API_KEY: "prueba-no-real",
      ABLY_PUBLIC_KEY: "prueba-no-real",
      ABLY_SECRET: "prueba-no-real",
    },
  },
];

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: E2E_SERVERS.base,
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
    },
  ],
  webServer: SERVER_ENVS.filter(({ key }) => (key !== "livePg" && key !== "setupPg") || PG_URL !== undefined).map(({ key, scenario, env }) => {
    const port = new URL(E2E_SERVERS[key]).port;
    return {
      command: `pnpm exec next dev --port ${port}`,
      // El servidor live no tiene adaptadores: su raíz respondería 500. /api/inbox responde 401 (aceptado por Playwright).
      // setupPg: /setup con SETUP_TOKEN responde el formulario de token antes de tocar la base; así la
      // comprobación no migra la base que la prueba recrea (/acceso ya inicializa el runtime en live).
      // livePg: /acceso inicializa el runtime y migra una base recién creada (las pruebas insertan usuarios después).
      url:
        E2E_SERVERS[key] +
        (key === "setupPg" ? "/setup" : key === "livePg" ? "/acceso" : env?.DATA_MODE === "live" ? "/api/inbox" : ""),
      env: {
        ...DATA_MODE_ENV,
        NEXT_DIST_DIR: `.next/e2e-${port}`,
        ...(scenario ? { MOCK_SCENARIO: scenario } : { MOCK_SCENARIO: "" }),
        ...env,
      },
      reuseExistingServer: false,
      timeout: 120 * 1000,
    };
  }),
});
