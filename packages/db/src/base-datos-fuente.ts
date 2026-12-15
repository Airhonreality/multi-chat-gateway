import postgres from "postgres";
import {
  crearProveedorBaseDatos,
  lanzarProblemas,
  problemasDeConfiguracion,
  problemasDeSoloLectura,
  type BaseDatosPort,
  type ColumnaInspeccionada,
  type ConfigBaseDatos,
  type ContextoBaseDatos,
  type EjecutorBaseDatos,
  type InspeccionBd,
  type ResultadoBaseDatos,
  type TablaInspeccionada,
  type TipoColumnaBd,
} from "@agency/core";
import type { SecretsPort } from "@agency/core";
import type { ToolProvider } from "@agency/core";

/*
 * Adaptador de Postgres para las fuentes `base_datos` (docs/decisions/e14-agentes-mcp.md, sección 5).
 * Vive en packages/db porque es el único paquete con driver de Postgres ya instalado (`postgres`);
 * core no puede importarlo (.dependency-cruiser.cjs, regla core-no-importa-adaptadores).
 *
 * - La cadena de conexión sale del puerto de secretos por nombre. Nunca se guarda, se imprime ni
 *   se devuelve. Los errores no reenvían el mensaje original (puede llevarla).
 * - La introspección lee el catálogo (pg_class, pg_attribute, has_*_privilege): no lee filas.
 * - La ejecución va en una transacción READ ONLY con statement_timeout = tiempo máximo de la
 *   herramienta. Así la base corta la consulta aunque el registro ya haya devuelto timeout.
 */

const OPCIONES_CONEXION = {
  prepare: false,
  connect_timeout: 5,
  onnotice: () => undefined,
} as const;

/** Tipo SQL (format_type) a tipo simplificado de la herramienta. Lo que no reconoce, es "otro". */
export function mapearTipoSql(formato: string): TipoColumnaBd {
  const t = formato.toLowerCase();
  if (t.endsWith("[]")) return "otro";
  if (/^(smallint|integer|bigint)/.test(t)) return "entero";
  if (/^(numeric|decimal|real|double precision)/.test(t)) return "numero";
  if (/^boolean/.test(t)) return "booleano";
  if (/^(text|character varying|character|varchar|char|uuid|citext|name)/.test(t)) return "texto";
  if (/^(date|timestamp|time)/.test(t)) return "fecha";
  return "otro";
}

/**
 * Inspección del catálogo con una conexión propia que se cierra al terminar. Devuelve solo
 * metadatos: nombres, tipos, permisos. Ninguna fila de datos.
 */
export async function inspeccionarBaseDatos(
  url: string,
  peticion: { esquema: string; tablas: string[] },
): Promise<InspeccionBd> {
  const sql = postgres(url, { ...OPCIONES_CONEXION, max: 1, idle_timeout: 1 });
  try {
    const [rol] = await sql<Array<{ superusuario: boolean; bypassRls: boolean }>>`
      select rolsuper as "superusuario", rolbypassrls as "bypassRls"
      from pg_roles where rolname = current_user`;

    const columnas = await sql<Array<{ tabla: string; columna: string; tipo: string; legible: boolean }>>`
      select c.relname as tabla, a.attname as columna,
             format_type(a.atttypid, a.atttypmod) as tipo,
             has_column_privilege(c.oid, a.attnum, 'SELECT') as legible
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      join pg_attribute a on a.attrelid = c.oid
      where n.nspname = ${peticion.esquema}
        and c.relname = any(${peticion.tablas})
        and a.attnum > 0 and not a.attisdropped
        and c.relkind in ('r', 'p', 'v', 'm', 'f')`;

    const privilegios = await sql<Array<{ tabla: string; privilegio: string }>>`
      select c.relname as tabla, p.priv as privilegio
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      cross join unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) as p(priv)
      where n.nspname = ${peticion.esquema}
        and c.relname = any(${peticion.tablas})
        and has_table_privilege(c.oid, p.priv)`;

    const [esquema] = await sql<Array<{ crear: boolean }>>`
      select has_schema_privilege(current_user, ${peticion.esquema}, 'CREATE') as "crear"`;

    const tablas: TablaInspeccionada[] = peticion.tablas.map((nombre) => {
      const filas = columnas.filter((c) => c.tabla === nombre);
      const cols: ColumnaInspeccionada[] = filas.map((c) => ({ nombre: c.columna, tipo: mapearTipoSql(c.tipo), legible: c.legible }));
      return { nombre, existe: filas.length > 0, columnas: cols };
    });
    const escritura = [
      ...privilegios.map((p) => `${p.tabla}:${p.privilegio}`),
      ...(esquema?.crear ? [`esquema:CREATE`] : []),
    ];
    return {
      tablas,
      escritura,
      superusuario: rol?.superusuario ?? false,
      bypassRls: rol?.bypassRls ?? false,
    };
  } finally {
    await sql.end({ timeout: 2 }).catch(() => undefined);
  }
}

/** Puerto de introspección para el registro y el descubrimiento. Resuelve el secreto por nombre. */
export function crearPuertoBaseDatos(secretos: SecretsPort): BaseDatosPort {
  return {
    async inspeccionar(peticion) {
      const url = await secretos.get({ organizationId: peticion.organizationId, name: peticion.secreto });
      return inspeccionarBaseDatos(url, { esquema: peticion.esquema, tablas: peticion.tablas });
    },
  };
}

/**
 * Ejecutor de consultas compiladas. Una conexión pequeña por fuente, abierta al crear el proveedor
 * y cerrada con `cerrar`. Cada consulta: transacción READ ONLY y statement_timeout del flujo.
 */
export function crearEjecutorBaseDatos(url: string): { ejecutar: EjecutorBaseDatos; cerrar: () => Promise<void> } {
  const sql = postgres(url, { ...OPCIONES_CONEXION, max: 2, idle_timeout: 5 });
  return {
    async ejecutar({ sql: texto, valores, tiempoMaxMs }) {
      if (!Number.isInteger(tiempoMaxMs) || tiempoMaxMs < 100 || tiempoMaxMs > 30_000) {
        throw new Error("tiempo máximo fuera de rango");
      }
      const filas = await sql.begin(async (tx) => {
        await tx.unsafe("set transaction read only");
        // Entero validado arriba: no es una interpolación de datos del usuario.
        await tx.unsafe(`set local statement_timeout = ${tiempoMaxMs}`);
        return tx.unsafe(texto, valores as never[]);
      });
      return [...filas] as Array<Record<string, unknown>>;
    },
    cerrar: () => sql.end({ timeout: 2 }).then(() => undefined, () => undefined),
  };
}

export interface OpcionesProveedorBaseDatos {
  organizationId: string;
  /** Nombre del secreto con la conexión de solo lectura. */
  secreto: string;
  config: ConfigBaseDatos;
  secretos: SecretsPort;
  maxResultBytes?: number;
}

/**
 * Abre el proveedor de herramientas de una fuente base_datos para un turno. Vuelve a verificar la
 * conexión (los permisos pueden haber cambiado desde el registro): si ya no es de solo lectura o la
 * lista blanca no coincide, no abre nada. Devuelve `cerrar` para liberar la conexión.
 */
export async function abrirProveedorBaseDatos(opciones: OpcionesProveedorBaseDatos): Promise<{
  proveedor: ToolProvider<ContextoBaseDatos, ResultadoBaseDatos>;
  cerrar: () => Promise<void>;
}> {
  const url = await opciones.secretos.get({ organizationId: opciones.organizationId, name: opciones.secreto });
  const inspeccion = await inspeccionarBaseDatos(url, {
    esquema: opciones.config.esquema,
    tablas: opciones.config.tablas.map((t) => t.nombre),
  });
  lanzarProblemas(problemasDeSoloLectura(inspeccion));
  lanzarProblemas(problemasDeConfiguracion(opciones.config, inspeccion));

  const ejecutor = crearEjecutorBaseDatos(url);
  const proveedor = crearProveedorBaseDatos({
    config: opciones.config,
    inspeccion,
    ejecutar: ejecutor.ejecutar,
    ...(opciones.maxResultBytes !== undefined ? { maxResultBytes: opciones.maxResultBytes } : {}),
  });
  return { proveedor, cerrar: ejecutor.cerrar };
}

