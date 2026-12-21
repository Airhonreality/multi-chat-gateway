/**
 * Hash por tabla con clave natural (D118). Compara el contenido de la base por lo que identifica a cada fila en el mundo
 * real, no por los uuid que genera el contenedor: esos uuid salen de un contador que depende del orden de las llamadas, así
 * que dos pasadas con los mismos mensajes pero en otro orden darían hashes distintos sin que hubiera ningún dato distinto.
 *
 * Reglas:
 * - Clave natural por tabla (CLAVES): organización por nombre; canal por proveedor y cuenta externa; conversación por canal
 *   y chat_jid; contacto por teléfono, o por el id externo de su identidad; identidad de contacto por canal e id externo;
 *   mensaje por canal y providerMessageId.
 * - Una columna uuid que es clave externa (FK) se sustituye por la clave natural de la fila padre, recursivamente. Las
 *   FK se leen de information_schema, no de una lista a mano. Una FK a una tabla vacía vale null.
 * - La columna id (uuid de clave primaria que no es FK) no se compara: su valor es el del contador.
 * - Ninguna otra columna de datos se excluye. Solo created_at y updated_at quedan fuera: la base las rellena con now()
 *   cuando el repositorio no las pasa, así que dependen del reloj real y no del contenido.
 * - Una tabla con filas y sin clave natural lanza error. Así una tabla nueva no se queda fuera del hash en silencio.
 *
 * Cada tabla se ordena por su clave natural y después por el contenido completo de la fila, así que el orden de inserción
 * no cambia el hash.
 */
import { createHash } from "node:crypto";
import type { DbClient } from "@agency/db";

type Db = DbClient["db"];
type Fila = Record<string, unknown>;

export interface TablaHash {
  tabla: string;
  filas: number;
  sha256: string;
}

/** Columnas de marca de creación y actualización: el valor por defecto es now() de la base, no el contenido. */
export function esColumnaDeSistema(nombre: string): boolean {
  return nombre === "created_at" || nombre === "updated_at";
}

/** Expresión SQL de una columna FK de una fila concreta (la tabla y el alias quedan fijados al crearla). */
type MapeadorFk = (columna: string) => string;

/**
 * Clave natural de cada tabla con datos del historial. Recibe el alias de la tabla y un mapeador de sus columnas FK; devuelve
 * las expresiones (texto) que forman la clave.
 */
const CLAVES: Record<string, (a: string, fk: MapeadorFk) => string[]> = {
  organizations: (a) => [`${a}."name"::text`],
  channels: (a, fk) => [fk("organization_id"), `${a}."provider"::text`, `${a}."external_account_id"::text`],
  contacts: (a, fk) => [
    fk("organization_id"),
    `coalesce(${a}."phone_e164", (select string_agg(ci."external_id", ',' order by ci."external_id") from contact_identities ci where ci."contact_id" = ${a}."id"), ${a}."display_name")`,
  ],
  contact_identities: (a, fk) => [fk("channel_id"), `${a}."external_id"::text`],
  conversations: (a, fk) => [fk("channel_id"), `coalesce(${a}."chat_jid", ${a}."identity_id"::text)`],
  messages: (a, fk) => [fk("channel_id"), `coalesce(${a}."provider_message_id", '')`],
  history_import_progress: (_a, fk) => [fk("organization_id"), fk("channel_id")],
};

interface Esquema {
  /** tabla -> columna -> tabla y columna referenciadas (claves externas). */
  fk: Map<string, Map<string, { tabla: string; columna: string }>>;
  /** tabla -> columnas de la clave primaria. */
  pk: Map<string, string[]>;
  /** tabla -> número de filas. */
  filas: Map<string, number>;
}

function filas(res: unknown): Fila[] {
  return (Array.isArray(res) ? res : (res as { rows: Fila[] }).rows) as Fila[];
}

function comillas(identificador: string): string {
  return `"${identificador.replace(/"/g, '""')}"`;
}

async function leerEsquema(db: Db): Promise<Esquema> {
  const tablas = filas(
    await db.execute(
      "select table_name as nombre from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name",
    ),
  ).map((r) => String(r.nombre));
  const fk = new Map<string, Map<string, { tabla: string; columna: string }>>();
  for (const r of filas(
    await db.execute(`
      select kcu.table_name as tabla, kcu.column_name as columna, ccu.table_name as ref_tabla, ccu.column_name as ref_columna
        from information_schema.table_constraints tc
        join information_schema.key_column_usage kcu on kcu.constraint_name = tc.constraint_name and kcu.table_schema = tc.table_schema
        join information_schema.constraint_column_usage ccu on ccu.constraint_name = tc.constraint_name and ccu.table_schema = tc.table_schema
       where tc.constraint_type = 'FOREIGN KEY' and tc.table_schema = 'public'`),
  )) {
    const porTabla = fk.get(String(r.tabla)) ?? new Map<string, { tabla: string; columna: string }>();
    porTabla.set(String(r.columna), { tabla: String(r.ref_tabla), columna: String(r.ref_columna) });
    fk.set(String(r.tabla), porTabla);
  }
  const pk = new Map<string, string[]>();
  for (const r of filas(
    await db.execute(`
      select tc.table_name as tabla, kcu.column_name as columna
        from information_schema.table_constraints tc
        join information_schema.key_column_usage kcu on kcu.constraint_name = tc.constraint_name and kcu.table_schema = tc.table_schema
       where tc.constraint_type = 'PRIMARY KEY' and tc.table_schema = 'public'
       order by tc.table_name, kcu.ordinal_position`),
  )) {
    const lista = pk.get(String(r.tabla)) ?? [];
    lista.push(String(r.columna));
    pk.set(String(r.tabla), lista);
  }
  const filasPorTabla = new Map<string, number>();
  for (const tabla of tablas) {
    const [conteo] = filas(await db.execute(`select count(*)::int as n from ${comillas(tabla)}`));
    filasPorTabla.set(tabla, Number(conteo?.n ?? 0));
  }
  return { fk, pk, filas: filasPorTabla };
}

/** Mapeador de las columnas FK de `tabla`, vistas desde la fila con alias `alias`. */
function mapeadorFk(esquema: Esquema, tabla: string, alias: string, profundidad: number): MapeadorFk {
  return (columna) => {
    const ref = esquema.fk.get(tabla)?.get(columna);
    if (!ref) throw new Error(`clave natural: ${tabla}.${columna} no es clave externa`);
    if ((esquema.filas.get(ref.tabla) ?? 0) === 0) return "null::text";
    const claveRef = CLAVES[ref.tabla];
    if (!claveRef) throw new Error(`sin clave natural: ${ref.tabla} (referenciada desde ${tabla}.${columna})`);
    if (profundidad > 6) throw new Error("clave natural: referencias demasiado profundas");
    const r = `r${profundidad}`;
    const partes = claveRef(r, mapeadorFk(esquema, ref.tabla, r, profundidad + 1));
    return `(select concat_ws('|', ${partes.join(", ")}) from ${comillas(ref.tabla)} ${r} where ${r}.${comillas(ref.columna)} = ${alias}.${comillas(columna)})`;
  };
}

/** Columnas de una tabla con su tipo, en orden de definición. */
async function columnasDe(db: Db, tabla: string): Promise<Array<{ nombre: string; tipo: string }>> {
  return filas(
    await db.execute(
      `select column_name as nombre, udt_name as tipo from information_schema.columns where table_schema = 'public' and table_name = '${tabla}' order by ordinal_position`,
    ),
  ).map((r) => ({ nombre: String(r.nombre), tipo: String(r.tipo) }));
}

/** Hash por clave natural de cada tabla de la base, en orden de nombre. Lanza si una tabla con filas no tiene clave natural. */
export async function hashPorClaveNatural(db: Db): Promise<TablaHash[]> {
  const esquema = await leerEsquema(db);
  const salida: TablaHash[] = [];
  for (const [tabla, n] of esquema.filas) {
    const hash = createHash("sha256");
    if (n === 0) {
      salida.push({ tabla, filas: 0, sha256: hash.digest("hex") });
      continue;
    }
    const clave = CLAVES[tabla];
    if (!clave) throw new Error(`sin clave natural: ${tabla} (${n} filas)`);
    const pkDeTabla = esquema.pk.get(tabla) ?? [];
    const fkTabla = esquema.fk.get(tabla) ?? new Map<string, { tabla: string; columna: string }>();
    const columnas = (await columnasDe(db, tabla)).filter((c) => {
      if (esColumnaDeSistema(c.nombre)) return false;
      // La clave primaria uuid que no es FK es el id generado: su identidad va en la clave natural.
      return !(pkDeTabla.includes(c.nombre) && c.tipo === "uuid" && !fkTabla.has(c.nombre));
    });
    const fk = mapeadorFk(esquema, tabla, "t", 0);
    const expresiones = columnas.map((c) => ({
      nombre: c.nombre,
      sql: fkTabla.has(c.nombre) ? fk(c.nombre) : `t.${comillas(c.nombre)}::text`,
    }));
    const partesClave = clave("t", fk);
    const orden = [...partesClave, ...expresiones.map((e) => e.sql)].map((s) => `(${s}) collate "C"`).join(", ");
    const seleccion = expresiones.map((e) => `${e.sql} as ${comillas(e.nombre)}`).join(", ");
    const res = filas(await db.execute(`select ${seleccion} from ${comillas(tabla)} t order by ${orden}`));
    for (const fila of res) hash.update(`${JSON.stringify(expresiones.map((e) => fila[e.nombre] ?? null))}\n`);
    salida.push({ tabla, filas: res.length, sha256: hash.digest("hex") });
  }
  return salida;
}

/** Hash total de una lista de tablas. */
export function hashTotal(tablas: readonly TablaHash[]): string {
  const hash = createHash("sha256");
  for (const t of tablas) hash.update(`${t.tabla}:${t.filas}:${t.sha256}\n`);
  return hash.digest("hex");
}

/** Compara dos pasadas tabla a tabla. Devuelve las tablas que difieren (vacío si son iguales). */
export function tablasQueDifieren(a: readonly TablaHash[], b: readonly TablaHash[]): string[] {
  const porNombre = new Map(b.map((t) => [t.tabla, t]));
  const difieren: string[] = [];
  for (const t of a) {
    const otra = porNombre.get(t.tabla);
    if (!otra || otra.sha256 !== t.sha256 || otra.filas !== t.filas) difieren.push(t.tabla);
  }
  for (const t of b) if (!a.some((x) => x.tabla === t.tabla)) difieren.push(t.tabla);
  return difieren;
}
