/**
 * Marca de sincronización de la sesión de Baileys (`creds.accountSyncCounter`).
 *
 * Baileys, al reconectar con la marca > 0, no pide el historial al servidor y pasa a Online al instante
 * ("Reconnection with existing sync data, skipping history sync wait"). Si el almacén de historial del gateway
 * está vacío (base borrada o recién creada), esa espera es mentira: el historial nunca llega. Con el almacén
 * vacío la marca se pone a 0 en memoria para que Baileys pida la sincronización completa. La sesión (claves,
 * identidad) no se toca; Baileys vuelve a escribir la marca cuando la sincronización termina.
 */
export function resolveSyncMarker(accountSyncCounter: number, historyEmpty: boolean): number {
  return historyEmpty ? 0 : accountSyncCounter;
}
