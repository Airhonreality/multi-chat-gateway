import { existsSync, promises as fs } from "node:fs";
import * as path from "node:path";

/*
 * Marca de "parada manual" del gateway de WhatsApp (server only). La deja el lanzador con
 * `multichatgateway.sh --stop` en MCG_STATE_DIR; mientras exista, el arranque automático al abrir /canales
 * NO arranca el gateway. Solo la borra el botón "Conectar WhatsApp" (acción manual, connectGatewayAction).
 *
 * El lanzador (bash) escribe el mismo fichero: si cambia el nombre o el formato, cambiarlo también allí.
 * La marca no contiene secretos: solo fecha, origen y motivo.
 */

export const MARCA_PARADA_MANUAL = "gateway-parada-manual.json";

export interface MarcaParadaManual {
  fecha: string;
  origen: string;
  motivo: string;
}

/** Ruta de la marca dentro de la carpeta de estado (MCG_STATE_DIR). Sin carpeta de estado no hay marca. */
export function rutaMarcaParadaManual(stateDir: string): string | null {
  const dir = stateDir.trim();
  return dir.length > 0 ? path.join(dir, MARCA_PARADA_MANUAL) : null;
}

/** Sí si el lanzador dejó la marca de parada manual. Ante la duda (fichero presente pero ilegible) cuenta como parada. */
export function hayParadaManualSync(stateDir: string): boolean {
  const ruta = rutaMarcaParadaManual(stateDir);
  return ruta !== null && existsSync(ruta);
}

/** Lo mismo que hayParadaManualSync, asíncrono. */
export async function hayParadaManual(stateDir: string): Promise<boolean> {
  const ruta = rutaMarcaParadaManual(stateDir);
  if (ruta === null) return false;
  try {
    await fs.access(ruta);
    return true;
  } catch {
    return false;
  }
}

/** Sí si el arranque automático (al abrir /canales) puede arrancar el gateway. */
export async function puedeArrancarseAutomaticamente(stateDir: string): Promise<boolean> {
  return !(await hayParadaManual(stateDir));
}

/** Borra la marca. Lo llama solo la acción manual "Conectar WhatsApp". Si no existe, no hace nada. */
export async function borrarMarcaParadaManual(stateDir: string): Promise<void> {
  const ruta = rutaMarcaParadaManual(stateDir);
  if (ruta === null) return;
  await fs.rm(ruta, { force: true });
}

/** Escribe la marca con el mismo formato que el lanzador. Lo usan las pruebas; la app no la crea en uso normal. */
export async function escribirMarcaParadaManual(stateDir: string, marca: MarcaParadaManual): Promise<void> {
  const ruta = rutaMarcaParadaManual(stateDir);
  if (ruta === null) return;
  await fs.mkdir(stateDir, { recursive: true });
  await fs.writeFile(ruta, `${JSON.stringify(marca)}\n`, { mode: 0o600 });
}
