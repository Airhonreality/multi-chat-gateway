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
 * Respuesta de una acción POST de la bandeja (reintento, modo, decisión sobre un borrador). Mismo
 * motivo que `sendResponse`: la primera petición a la ruta la compila `next dev`, y el plazo de
 * `expect` no basta bajo carga. La prueba espera la respuesta y luego comprueba la interfaz.
 */
export function mutationResponse(page: Page, pathPattern: RegExp) {
  return page.waitForResponse(
    (res) => res.request().method() === "POST" && pathPattern.test(new URL(res.url()).pathname),
    { timeout: 60_000 },
  );
}

/**
 * Desplazamiento de puertos de E2E (variable E2E_PORT_OFFSET, 0 por defecto). Permite ejecutar la
 * suite junto a un `pnpm dev` que ya ocupa el 3000: con E2E_PORT_OFFSET=100 la base pasa a 3100.
 * Entero entre 0 y 1000; cualquier otro valor aborta la carga para no arrancar en puertos inesperados.
 */
export const E2E_PORT_OFFSET: number = parseE2EPortOffset(process.env.E2E_PORT_OFFSET);

function parseE2EPortOffset(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return 0;
  if (!/^\d+$/.test(raw.trim())) throw new Error(`E2E_PORT_OFFSET debe ser un entero (recibido: "${raw}")`);
  const value = Number(raw.trim());
  if (value > 1000) throw new Error(`E2E_PORT_OFFSET fuera de rango (0-1000): ${value}`);
  return value;
}

/** URL local de E2E para un puerto base (3000-3011), con el desplazamiento aplicado. */
function e2eUrl(basePort: number): string {
  return `http://localhost:${basePort + E2E_PORT_OFFSET}`;
}

/**
 * Un servidor por escenario de datos (MOCK_SCENARIO se fija al arrancar). Los puertos los usan
 * tanto playwright.config.ts como las pruebas. `base` no tiene escenario (camino feliz).
 * Puertos base: 3000-3011. Con E2E_PORT_OFFSET se desplazan todos a la vez.
 */
export const E2E_SERVERS = {
  base: e2eUrl(3000),
  inboxVacia: e2eUrl(3001),
  envioFallido: e2eUrl(3002),
  envioDesconocido: e2eUrl(3003),
  conflictoAutomode: e2eUrl(3004),
  ventanaCerrada: e2eUrl(3005),
  // Servidores propios para las capturas: la secuencia de fallos de envio-fallido se consume
  // en orden, así que no puede compartirse con las pruebas funcionales en paralelo.
  capturaEnvioFallido: e2eUrl(3006),
  capturaEnvioDesconocido: e2eUrl(3007),
  // Servidor propio de reintento (ux-mutaciones-error): la cola de envio-fallido no se comparte con bandeja.
  envioFallidoReintento: e2eUrl(3012),
  // Subida local de medios grandes (ver media-local-tamano.spec.ts): servidor con MEDIA_HMAC_SECRET.
  mediaLocal: e2eUrl(3013),
  // Rol operador (MOCK_SESSION_ROLE): debe recibir 403 en acciones de admin.
  operador: e2eUrl(3008),
  // DATA_MODE=live con variables ficticias: sin adaptador de sesion, toda ruta protegida responde 401.
  live: e2eUrl(3009),
  // DATA_MODE=live sobre Postgres real (DATABASE_URL). Solo existe si DATABASE_URL está definida.
  livePg: e2eUrl(3010),
  // E13: instalación desde cero (asistente, canales, IA). Base propia (E2E_SETUP_DB_NAME), token de prueba.
  setupPg: e2eUrl(3011),
} as const;

/** Base de datos de la instalación E2E. La prueba la recrea al empezar; no es la base de desarrollo. */
export const E2E_SETUP_DB_NAME = "agency_e2e_setup";

/** Misma URL de Postgres, otra base (solo cambia el nombre de la base). */
export function withDatabaseName(url: string, name: string): string {
  const target = new URL(url);
  target.pathname = `/${name}`;
  return target.toString();
}
