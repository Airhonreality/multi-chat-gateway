import { defineConfig } from "vitest/config";

// Pruebas de la CLI `pnpm agentes`. Las que usan Postgres real son *.pg.test.ts y se omiten sin DATABASE_URL.
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
  },
});
