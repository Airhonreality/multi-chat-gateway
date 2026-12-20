import { sql, type AnyColumn, type SQL } from "drizzle-orm";
import { esNombreReal } from "@agency/core";

/**
 * Nombre real de un contacto o de un chat, o null si el valor no es un nombre. Un handle ("@usuario"), un JID, la
 * marca "(sin nombre)" o un identificador numérico (también uno corto) identifican y no nombran: no se guardan.
 * El nombre real viene de notify/pushName; si no hay, el campo queda vacío.
 *
 * Es la regla de persistencia de nombres de la base: la misma función que usan core, gateway y web (esNombreReal, DP3).
 */
export function nombreRealWhatsapp(name: string | null | undefined): string | null {
  return esNombreReal(name) ? (name ?? "").trim() : null;
}

/** Columnas de un nombre guardado en una tabla: el texto, su rango y su marca. */
export interface ColumnasNombre {
  texto: AnyColumn;
  rango: AnyColumn;
  marca: AnyColumn;
}

/** Nombre candidato ya validado como real: texto recortado, rango y marca (null = heredado, cuenta como 0). */
export interface NombreCandidato {
  texto: string;
  rango: number | null;
  marca: number | null;
}

/**
 * Condición SQL de la regla de sustitución (DP2), para usarla dentro de ON CONFLICT DO UPDATE. El candidato gana si su
 * rango es mayor; con el mismo rango, si su marca es mayor; con la misma marca, si su texto es mayor en orden de código
 * (COLLATE "C": orden de bytes UTF-8, el mismo que compararTextoCodigo en core). Un heredado (rango o marca nulos) cuenta
 * como 0. La comparación y la escritura van en la misma sentencia, así que son atómicas por fila.
 */
export function sqlGanaNombre(candidato: NombreCandidato, guardado: ColumnasNombre): SQL {
  const rango = sql`coalesce(${candidato.rango}::integer, 0)`;
  const marca = sql`coalesce(${candidato.marca}::bigint, 0)`;
  const rangoGuardado = sql`coalesce(${guardado.rango}, 0)`;
  const marcaGuardada = sql`coalesce(${guardado.marca}, 0)`;
  const textoGuardado = sql`coalesce(${guardado.texto}, '')::text`;
  return sql`(${rango} > ${rangoGuardado}
    or (${rango} = ${rangoGuardado} and ${marca} > ${marcaGuardada})
    or (${rango} = ${rangoGuardado} and ${marca} = ${marcaGuardada} and (${candidato.texto}::text) collate "C" > (${textoGuardado}) collate "C"))`;
}

/**
 * Valores SQL de texto, rango y marca para un ON CONFLICT DO UPDATE: cada uno cambia solo si gana el candidato
 * (sqlGanaNombre). Si no gana, la fila conserva su nombre. El llamador los asigna a sus columnas (ver los repositorios).
 */
export function asignacionesNombre(candidato: NombreCandidato, guardado: ColumnasNombre): { texto: SQL; rango: SQL; marca: SQL } {
  const gana = sqlGanaNombre(candidato, guardado);
  return {
    texto: sql`case when ${gana} then ${candidato.texto}::text else ${guardado.texto} end`,
    rango: sql`case when ${gana} then ${candidato.rango}::integer else ${guardado.rango} end`,
    marca: sql`case when ${gana} then ${candidato.marca}::bigint else ${guardado.marca} end`,
  };
}

/** Candidato a nombre guardado con su rango y su marca. Null si el texto no es un nombre real (no se escribe nada). */
export function nombreCandidato(
  texto: string | null | undefined,
  rango: number | null | undefined,
  marca: number | null | undefined,
): NombreCandidato | null {
  const real = nombreRealWhatsapp(texto);
  return real === null ? null : { texto: real, rango: rango ?? null, marca: marca ?? null };
}
