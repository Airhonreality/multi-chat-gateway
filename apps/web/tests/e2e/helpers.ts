/**
 * Fila de conversación: su nombre accesible empieza por el nombre del contacto y sigue la hora.
 * Así "Ana García 1" no coincide con "Ana García 17".
 */
export function conversationRowMatcher(name: string): RegExp {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escaped}\\s\\d{2}:\\d{2}`);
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
} as const;
