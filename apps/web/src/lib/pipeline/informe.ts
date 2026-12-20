import * as fs from "node:fs";
import * as path from "node:path";
import { producirInforme, type ContadoresCola, type Informe, type VentanaPasada } from "@agency/core";
import { type Db, leerContadoresBase } from "@agency/db";
import { leerDiario } from "./diario";

export interface ProducirInformePasadaInput {
  /** Base de la pasada (una copia, nunca la viva: diseño §7.1). */
  db: Db;
  organizationId: string;
  /** Carpeta de la pasada: contiene el diario de intervenciones. */
  carpeta: string;
  ventana: VentanaPasada;
  /**
   * Contadores de la cola del gateway (COUNT en el proceso del gateway, D59 y D60). La pasada los pasa en el
   * momento del informe; no se guardan.
   */
  cola: () => Promise<ContadoresCola>;
  generado: Date;
}

/**
 * Etapa (h) del pipeline sobre una pasada: produce el informe leyendo la base, la cola y el diario en esta llamada
 * (COUNT al leer, D60). No escribe nada: el fichero `informe-pasada-N.json` lo guarda quien ejecuta la pasada.
 */
export function producirInformePasada(input: ProducirInformePasadaInput): Promise<Informe> {
  return producirInforme(
    {
      base: () => leerContadoresBase(input.db, input.organizationId),
      cola: input.cola,
      diario: async () => leerDiario(input.carpeta),
    },
    input.ventana,
    input.generado,
  );
}

export interface EscribirInformePasadaInput {
  /** Carpeta de la pasada. */
  carpeta: string;
  /** Número de la pasada: el fichero es informe-pasada-N.json. */
  numero: number;
  informe: Informe;
}

/** Guarda el informe de la pasada como informe-pasada-N.json con permisos 0600 (diseño §3.8). Devuelve la ruta. */
export function escribirInformePasada(input: EscribirInformePasadaInput): string {
  const archivo = path.join(input.carpeta, `informe-pasada-${input.numero}.json`);
  fs.writeFileSync(archivo, `${JSON.stringify(input.informe, null, 2)}\n`, { mode: 0o600 });
  // writeFileSync no cambia el modo de un fichero que ya existía: se fija explícitamente.
  fs.chmodSync(archivo, 0o600);
  return archivo;
}
