import { defineConfig, devices } from "@playwright/test";
import { E2E_SERVERS } from "./tests/e2e/helpers";

/**
 * E2E contra DATA_MODE=mock. MOCK_SCENARIO se fija al arrancar cada servidor (un puerto por
 * escenario de datos). Los estados solo de interfaz (?ui=) usan el servidor base.
 */
const DATA_MODE_ENV = {
  DATA_MODE: "mock",
  CHANNEL_MODE: "simulated",
  APP_URL: "http://localhost:3000",
};

const SERVER_ENVS: Array<{ key: keyof typeof E2E_SERVERS; scenario: string | null }> = [
  { key: "base", scenario: null },
  { key: "inboxVacia", scenario: "inbox-vacia" },
  { key: "envioFallido", scenario: "envio-fallido" },
  { key: "envioDesconocido", scenario: "envio-desconocido" },
  { key: "conflictoAutomode", scenario: "conflicto-automode" },
  { key: "ventanaCerrada", scenario: "ventana-cerrada" },
  { key: "capturaEnvioFallido", scenario: "envio-fallido" },
  { key: "capturaEnvioDesconocido", scenario: "envio-desconocido" },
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
  webServer: SERVER_ENVS.map(({ key, scenario }) => {
    const port = new URL(E2E_SERVERS[key]).port;
    return {
      command: `pnpm exec next dev --port ${port}`,
      url: E2E_SERVERS[key],
      env: {
        ...DATA_MODE_ENV,
        NEXT_DIST_DIR: `.next/e2e-${port}`,
        ...(scenario ? { MOCK_SCENARIO: scenario } : { MOCK_SCENARIO: "" }),
      },
      reuseExistingServer: false,
      timeout: 120 * 1000,
    };
  }),
});
