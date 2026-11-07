import type { Page } from "@playwright/test";

/**
 * Fila de conversación: su nombre accesible empieza por el nombre del contacto y sigue la hora.
 * Así "Ana García 1" no coincide con "Ana García 17".
 */
export function conversationRowMatcher(name: string): RegExp {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escaped}\\s\\d{2}:\\d{2}`);
}

/**
 * Respuesta del envío de un mensaje del operador (POST de mensajes). El estado final del mensaje
 * depende de ella: la prueba espera la respuesta y después el estado, en lugar de confiar en el
 * plazo de `expect` (la primera petición a una ruta de `next dev` la compila, y bajo carga eso
 * puede tardar más que el plazo por defecto).
 */
export function sendResponse(page: Page) {
  return page.waitForResponse(
    (res) =>
      res.request().method() === "POST" && /\/api\/inbox\/conversations\/[^/]+\/messages$/.test(new URL(res.url()).pathname),
    { timeout: 60_000 },
  );
}

/**
 * Un servidor por escenario de datos (MOCK_SCENARIO se fija al arrancar). Los puertos los usan
 * tanto playwright.config.ts como las pruebas. `base` no tiene escenario (camino feliz).
 */
export const E2E_SERVERS = {
  base: "http://localhost:3000",
  inboxVacia: "http://localhost:3001",
  envioFallido: "http://localhost:3002",
  envioDesconocido: "http://localhost:3003",
  conflictoAutomode: "http://localhost:3004",
  ventanaCerrada: "http://localhost:3005",
  // Servidores propios para las capturas: la secuencia de fallos de envio-fallido se consume
  // en orden, así que no puede compartirse con las pruebas funcionales en paralelo.
  capturaEnvioFallido: "http://localhost:3006",
  capturaEnvioDesconocido: "http://localhost:3007",
  // Rol operador (MOCK_SESSION_ROLE): debe recibir 403 en acciones de admin.
  operador: "http://localhost:3008",
  // DATA_MODE=live con variables ficticias: sin adaptador de sesion, toda ruta protegida responde 401.
  live: "http://localhost:3009",
  // DATA_MODE=live sobre Postgres real (DATABASE_URL). Solo existe si DATABASE_URL está definida.
  livePg: "http://localhost:3010",
  // E13: instalación desde cero (asistente, canales, IA). Base propia (E2E_SETUP_DB_NAME), token de prueba.
  setupPg: "http://localhost:3011",
} as const;

/** Base de datos de la instalación E2E. La prueba la recrea al empezar; no es la base de desarrollo. */
export const E2E_SETUP_DB_NAME = "agency_e2e_setup";

/** Misma URL de Postgres, otra base (solo cambia el nombre de la base). */
export function withDatabaseName(url: string, name: string): string {
  const target = new URL(url);
  target.pathname = `/${name}`;
  return target.toString();
}
