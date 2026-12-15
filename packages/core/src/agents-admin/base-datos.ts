import { JsonSchemaNode, Slug, ToolDefinition } from "@agency/contracts";
import { z } from "zod";
import { validateAgainstSchema } from "../ai/json-schema-subset";
import type { RegistryOutcome, ToolProvider } from "../ai/tool-registry";
import type { ProblemaAgentes } from "./errors";
import type { HerramientaDescubierta } from "./ports";

/*
 * Fuentes de base de datos (docs/decisions/e14-agentes-mcp.md, secciones 5 y 6). Este módulo es puro:
 * no conoce ningún driver. La introspección real y la ejecución las implementa packages/db.
 *
 * Reglas:
 * - El modelo nunca escribe SQL. Cada tabla de la lista blanca produce UNA herramienta,
 *   `base_datos.<tabla>.buscar`, con filtros de operadores acotados (igual, contiene, rango) y un
 *   límite. Su esquema no admite más propiedades (additionalProperties: false).
 * - Nombres de esquema, tabla y columna salen solo de la configuración validada, nunca de los
 *   argumentos. Los valores viajan como parámetros ($1, $2...): nunca se interpolan.
 * - `organization_id` lo pone el servidor, desde el contexto. El modelo no puede filtrarlo.
 * - Cada tabla declara explícitamente si tiene `organization_id`. Si la declaración no coincide con
 *   la base, la tabla se rechaza: una tabla sin organización se lee completa.
 * - La conexión es de solo lectura: se verifica al registrar (sin escritura, sin superusuario, sin
 *   BYPASSRLS) y la ejecución va en una transacción READ ONLY con tiempo máximo.
 */

export const LIMITE_FILAS_MAX = 500;
export const LIMITE_FILAS_DEFECTO = 100;
export const TIEMPO_BD_DEFECTO_MS = 5_000;
/** Tope de bytes del resultado de una búsqueda. Por encima se recortan filas y se marca `truncado`. */
export const LIMITE_BYTES_BD = 200_000;
/** Columna que identifica la organización. No se filtra desde el modelo. */
export const COLUMNA_ORGANIZACION = "organization_id";
const LONGITUD_MAX_TEXTO_FILTRO = 500;

export const OPERADORES_FILTRO = ["igual", "contiene", "rango"] as const;
export type OperadorFiltro = (typeof OPERADORES_FILTRO)[number];

export const TIPOS_COLUMNA = ["texto", "numero", "entero", "booleano", "fecha", "otro"] as const;
export type TipoColumnaBd = (typeof TIPOS_COLUMNA)[number];

/** Campo de `secret_refs` que guarda el nombre del secreto con la conexión de la fuente. */
export const CAMPO_CONEXION_BD = "conexion";

/** Nombre de la conexión: el valor vive en secretos. Mismo formato que `SecretRef` de packages/db. */
const NOMBRE_SECRETO = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,119}$/;
const NOMBRE_FUENTE = /^[a-z][a-z0-9_]{0,31}$/;

/* ------------------------------------------------------------------ */
/*  Configuración (lista blanca)                                      */
/* ------------------------------------------------------------------ */

function hayDuplicados(valores: string[]): string | undefined {
  const vistos = new Set<string>();
  for (const v of valores) {
    if (vistos.has(v)) return v;
    vistos.add(v);
  }
  return undefined;
}

export const FiltroBd = z
  .strictObject({
    columna: Slug,
    operadores: z.array(z.enum(OPERADORES_FILTRO)).min(1).max(3),
  })
  .superRefine((f, ctx) => {
    if (hayDuplicados(f.operadores) !== undefined) {
      ctx.addIssue({ code: "custom", path: ["operadores"], message: "Operador repetido" });
    }
  });
export type FiltroBd = z.infer<typeof FiltroBd>;

export const TablaBd = z
  .strictObject({
    nombre: Slug,
    /** Indicador explícito y obligatorio: true si la tabla tiene `organization_id`. Sin valor por defecto. */
    tieneOrganizationId: z.boolean(),
    /** Columnas que se devuelven. Toda columna usada en un filtro debe estar aquí. */
    columnas: z.array(Slug).min(1).max(40),
    filtros: z.array(FiltroBd).max(20).default([]),
    limiteFilas: z.number().int().min(1).max(LIMITE_FILAS_MAX).optional(),
  })
  .superRefine((t, ctx) => {
    const repetida = hayDuplicados(t.columnas);
    if (repetida !== undefined) ctx.addIssue({ code: "custom", path: ["columnas"], message: `Columna repetida: ${repetida}` });
    const filtradas = t.filtros.map((f) => f.columna);
    const repetidaFiltro = hayDuplicados(filtradas);
    if (repetidaFiltro !== undefined) ctx.addIssue({ code: "custom", path: ["filtros"], message: `Filtro repetido: ${repetidaFiltro}` });
    t.filtros.forEach((f, i) => {
      if (!t.columnas.includes(f.columna)) {
        ctx.addIssue({ code: "custom", path: ["filtros", i, "columna"], message: `La columna ${f.columna} no está en la lista blanca de columnas` });
      }
      if (f.columna === COLUMNA_ORGANIZACION) {
        ctx.addIssue({ code: "custom", path: ["filtros", i, "columna"], message: `${COLUMNA_ORGANIZACION} no se filtra desde el modelo` });
      }
    });
  });
export type TablaBd = z.infer<typeof TablaBd>;

export const ConfigBaseDatos = z
  .strictObject({
    esquema: Slug.default("public"),
    limiteFilas: z.number().int().min(1).max(LIMITE_FILAS_MAX).default(LIMITE_FILAS_DEFECTO),
    tiempoMaxMs: z.number().int().min(100).max(30_000).default(TIEMPO_BD_DEFECTO_MS),
    tablas: z.array(TablaBd).min(1).max(20),
  })
  .superRefine((c, ctx) => {
    const repetida = hayDuplicados(c.tablas.map((t) => t.nombre));
    if (repetida !== undefined) ctx.addIssue({ code: "custom", path: ["tablas"], message: `Tabla repetida: ${repetida}` });
  });
export type ConfigBaseDatos = z.infer<typeof ConfigBaseDatos>;

/**
 * Archivo de registro de una fuente de base de datos. Solo lleva el NOMBRE del secreto con la
 * conexión, nunca la cadena de conexión: cualquier otra clave (p. ej. `url`) hace fallar el registro.
 */
export const FuenteBdEntrada = ConfigBaseDatos.extend({
  name: z.string().regex(NOMBRE_FUENTE, "Usa minúsculas, dígitos y guion bajo, y empieza por letra"),
  kind: z.literal("base_datos"),
  secreto: z.string().regex(NOMBRE_SECRETO, "Nombre de secreto no válido"),
  enabled: z.boolean().optional(),
});
export type FuenteBdEntrada = z.infer<typeof FuenteBdEntrada>;

/* ------------------------------------------------------------------ */
/*  Introspección (la implementa packages/db)                         */
/* ------------------------------------------------------------------ */

export interface ColumnaInspeccionada {
  nombre: string;
  tipo: TipoColumnaBd;
  /** El usuario de la conexión tiene SELECT sobre la columna. */
  legible: boolean;
}

export interface TablaInspeccionada {
  nombre: string;
  existe: boolean;
  columnas: ColumnaInspeccionada[];
}

export interface InspeccionBd {
  /** Una entrada por tabla pedida. */
  tablas: TablaInspeccionada[];
  /** Privilegios de escritura del usuario: "tabla:INSERT", "esquema:CREATE"... Vacío en una fuente de solo lectura. */
  escritura: string[];
  superusuario: boolean;
  /** El usuario se salta la seguridad por filas: vería filas de otras organizaciones. */
  bypassRls: boolean;
}

export interface PeticionInspeccion {
  organizationId: string;
  /** Nombre del secreto con la cadena de conexión. Nunca el valor. */
  secreto: string;
  esquema: string;
  tablas: string[];
}

/** Puerto de introspección. Lo implementa packages/db; core no conoce el driver. */
export interface BaseDatosPort {
  inspeccionar(peticion: PeticionInspeccion): Promise<InspeccionBd>;
}

/* ------------------------------------------------------------------ */
/*  Verificación                                                      */
/* ------------------------------------------------------------------ */

/** Problemas que impiden usar la conexión, sea cual sea la tabla. Se reportan con código de solo lectura. */
export function problemasDeSoloLectura(insp: InspeccionBd): ProblemaAgentes[] {
  const problemas: ProblemaAgentes[] = [];
  if (insp.superusuario) {
    problemas.push({ codigo: "FUENTE_BD_NO_SOLO_LECTURA", mensaje: "El usuario de la conexión es superusuario" });
  }
  if (insp.bypassRls) {
    problemas.push({ codigo: "FUENTE_BD_NO_SOLO_LECTURA", mensaje: "El usuario de la conexión tiene BYPASSRLS" });
  }
  for (const privilegio of insp.escritura) {
    problemas.push({ codigo: "FUENTE_BD_NO_SOLO_LECTURA", mensaje: `El usuario de la conexión tiene permiso de escritura: ${privilegio}` });
  }
  return problemas;
}

/** Clave de un parámetro de la herramienta: `columna` (igual), `columna__contiene`, `columna__desde`, `columna__hasta`. */
interface EntradaFiltro {
  clave: string;
  columna: string;
  operador: OperadorFiltro;
  extremo?: "desde" | "hasta";
}

/** Traduce los filtros de la lista blanca a claves de parámetro. Solo lo usan la generación y la compilación. */
export function entradasDeFiltro(tabla: TablaBd): EntradaFiltro[] {
  const salida: EntradaFiltro[] = [];
  for (const f of tabla.filtros) {
    for (const op of f.operadores) {
      if (op === "igual") salida.push({ clave: f.columna, columna: f.columna, operador: "igual" });
      if (op === "contiene") salida.push({ clave: `${f.columna}__contiene`, columna: f.columna, operador: "contiene" });
      if (op === "rango") {
        salida.push({ clave: `${f.columna}__desde`, columna: f.columna, operador: "rango", extremo: "desde" });
        salida.push({ clave: `${f.columna}__hasta`, columna: f.columna, operador: "rango", extremo: "hasta" });
      }
    }
  }
  return salida;
}

/** Motivos por los que una tabla de la lista blanca no se puede usar contra la base inspeccionada. */
export function motivosDeTabla(tabla: TablaBd, inspeccion: TablaInspeccionada | undefined): string[] {
  if (!inspeccion || !inspeccion.existe) return ["tabla no encontrada en el esquema"];
  const motivos: string[] = [];
  const tieneOrg = inspeccion.columnas.some((c) => c.nombre === COLUMNA_ORGANIZACION);
  if (tabla.tieneOrganizationId && !tieneOrg) {
    motivos.push(`la lista blanca declara tieneOrganizationId: true pero la tabla no tiene ${COLUMNA_ORGANIZACION}`);
  }
  if (!tabla.tieneOrganizationId && tieneOrg) {
    motivos.push(`la tabla tiene ${COLUMNA_ORGANIZACION} pero la lista blanca declara tieneOrganizationId: false`);
  }
  const usadas = new Set([...tabla.columnas, ...tabla.filtros.map((f) => f.columna)]);
  for (const nombre of usadas) {
    const columna = inspeccion.columnas.find((c) => c.nombre === nombre);
    if (!columna) motivos.push(`columna inexistente: ${nombre}`);
    else if (!columna.legible) motivos.push(`sin permiso de lectura sobre la columna ${nombre}`);
  }
  for (const f of tabla.filtros) {
    const columna = inspeccion.columnas.find((c) => c.nombre === f.columna);
    if (!columna) continue;
    for (const op of f.operadores) {
      // igual y contiene: cualquier tipo escalar. rango: no tiene sentido sobre booleanos ni sobre tipos "otro".
      // "otro" (arrays, jsonb...) no admite comparación de igualdad con un texto.
      const admitido =
        op === "contiene" ||
        (op === "igual" && columna.tipo !== "otro") ||
        (op === "rango" && columna.tipo !== "otro" && columna.tipo !== "booleano");
      if (!admitido) motivos.push(`filtro ${op} no admitido sobre ${f.columna} (tipo ${columna.tipo})`);
    }
  }
  const claves = entradasDeFiltro(tabla).map((e) => e.clave);
  const repetida = hayDuplicados(claves);
  if (repetida !== undefined) motivos.push(`parámetro repetido: ${repetida}`);
  return motivos;
}

/** Problemas de la configuración frente a la base real: tablas rechazadas, con su motivo. */
export function problemasDeConfiguracion(config: ConfigBaseDatos, insp: InspeccionBd): ProblemaAgentes[] {
  const problemas: ProblemaAgentes[] = [];
  for (const tabla of config.tablas) {
    const inspeccion = insp.tablas.find((t) => t.nombre === tabla.nombre);
    for (const motivo of motivosDeTabla(tabla, inspeccion)) {
      problemas.push({ codigo: "FUENTE_INVALIDA", mensaje: `Tabla ${tabla.nombre}: ${motivo}` });
    }
  }
  return problemas;
}

/* ------------------------------------------------------------------ */
/*  Generación de herramientas                                        */
/* ------------------------------------------------------------------ */

/** Id de la herramienta de una tabla. Es estable: depende solo del nombre de la tabla. */
export const idHerramientaBd = (tabla: string): string => `base_datos.${tabla}.buscar`;

function esquemaDeTipo(tipo: TipoColumnaBd): JsonSchemaNode {
  switch (tipo) {
    case "numero":
      return { type: "number" };
    case "entero":
      return { type: "integer" };
    case "booleano":
      return { type: "boolean" };
    case "fecha":
      return { type: "string", maxLength: 40 };
    default:
      return { type: "string", maxLength: LONGITUD_MAX_TEXTO_FILTRO };
  }
}

/** Esquema de argumentos de una tabla: sus filtros permitidos y `limite`. Nada más. */
export function esquemaDeBusqueda(config: ConfigBaseDatos, tabla: TablaBd, insp: TablaInspeccionada): JsonSchemaNode {
  const propiedades: Record<string, JsonSchemaNode> = {};
  for (const entrada of entradasDeFiltro(tabla)) {
    const columna = insp.columnas.find((c) => c.nombre === entrada.columna);
    const tipo: TipoColumnaBd = columna?.tipo ?? "otro";
    propiedades[entrada.clave] = entrada.operador === "contiene" ? { type: "string", maxLength: LONGITUD_MAX_TEXTO_FILTRO } : esquemaDeTipo(tipo);
  }
  propiedades.limite = { type: "integer", minimum: 1, maximum: limiteDeTabla(config, tabla) };
  return { type: "object", properties: propiedades, additionalProperties: false };
}

export function limiteDeTabla(config: ConfigBaseDatos, tabla: TablaBd): number {
  return tabla.limiteFilas ?? config.limiteFilas;
}

export interface HerramientasBaseDatos {
  herramientas: HerramientaDescubierta[];
  /** Tablas que no producen herramienta, con su motivo. */
  rechazadas: Array<{ nombre: string; motivo: string }>;
}

/**
 * Una herramienta `base_datos.<tabla>.buscar` por tabla válida de la lista blanca. Las tablas con
 * problemas no producen herramienta y van a `rechazadas`. Todas son de solo lectura.
 */
export function generarHerramientasBaseDatos(config: ConfigBaseDatos, insp: InspeccionBd): HerramientasBaseDatos {
  const herramientas: HerramientaDescubierta[] = [];
  const rechazadas: HerramientasBaseDatos["rechazadas"] = [];
  for (const tabla of config.tablas) {
    const inspeccion = insp.tablas.find((t) => t.nombre === tabla.nombre);
    const motivos = motivosDeTabla(tabla, inspeccion);
    if (motivos.length > 0 || !inspeccion) {
      rechazadas.push({ nombre: idHerramientaBd(tabla.nombre), motivo: motivos.join("; ") || "tabla no encontrada en el esquema" });
      continue;
    }
    herramientas.push({
      id: idHerramientaBd(tabla.nombre),
      descripcion: `Busca filas de la tabla ${tabla.nombre} con filtros permitidos. Solo lectura.`,
      inputSchema: esquemaDeBusqueda(config, tabla, inspeccion),
      readOnly: true,
    });
  }
  return { herramientas, rechazadas };
}

/* ------------------------------------------------------------------ */
/*  Compilación a SQL parametrizado                                   */
/* ------------------------------------------------------------------ */

export interface ConsultaCompilada {
  sql: string;
  valores: unknown[];
}

/** Identificador entre comillas. Los nombres ya llegan validados por Slug; el escape es defensa extra. */
export function comillas(identificador: string): string {
  return `"${identificador.replace(/"/g, '""')}"`;
}

/**
 * Compila una búsqueda a SQL con parámetros. Los valores nunca se interpolan: van en `valores`.
 * Los argumentos deben estar validados contra el esquema de la herramienta antes de llamar aquí.
 */
export function compilarBusqueda(
  config: ConfigBaseDatos,
  tabla: TablaBd,
  args: Record<string, unknown>,
  organizationId: string | undefined,
): ConsultaCompilada {
  const valores: unknown[] = [];
  const parametro = (valor: unknown): string => {
    valores.push(valor);
    return `$${valores.length}`;
  };
  const condiciones: string[] = [];
  const entradas = new Map(entradasDeFiltro(tabla).map((e) => [e.clave, e]));

  for (const [clave, valor] of Object.entries(args)) {
    const entrada = entradas.get(clave);
    if (!entrada || valor === undefined) continue;
    const columna = comillas(entrada.columna);
    if (entrada.operador === "igual") {
      condiciones.push(`${columna} = ${parametro(valor)}`);
    } else if (entrada.operador === "contiene") {
      // Sin distinguir mayúsculas: lower() en ambos lados. strpos no usa comodines, así que no hay que escapar % ni _.
      condiciones.push(`strpos(lower(cast(${columna} as text)), lower(${parametro(valor)})) > 0`);
    } else {
      condiciones.push(entrada.extremo === "desde" ? `${columna} >= ${parametro(valor)}` : `${columna} <= ${parametro(valor)}`);
    }
  }

  if (tabla.tieneOrganizationId) {
    // Siempre al final y siempre desde el contexto del servidor.
    condiciones.push(`${comillas(COLUMNA_ORGANIZACION)} = ${parametro(organizationId)}`);
  }

  const tope = limiteDeTabla(config, tabla);
  const pedido = typeof args.limite === "number" ? Math.min(args.limite, tope) : tope;
  const columnas = tabla.columnas.map(comillas).join(", ");
  const origen = `${comillas(config.esquema)}.${comillas(tabla.nombre)}`;
  const where = condiciones.length > 0 ? ` where ${condiciones.join(" and ")}` : "";
  const sql = `select ${columnas} from ${origen}${where} limit ${parametro(pedido)}`;
  return { sql, valores };
}

/* ------------------------------------------------------------------ */
/*  Proveedor de herramientas (ToolProvider)                          */
/* ------------------------------------------------------------------ */

export interface ContextoBaseDatos {
  /** Organización del contexto del servidor. Solo se usa si la tabla tiene organization_id. */
  organizationId?: string | undefined;
}

export interface ResultadoBaseDatos {
  tabla: string;
  filas: Array<Record<string, unknown>>;
  /** true si se recortaron filas por el tope de bytes. */
  truncado: boolean;
}

export interface ConsultaEjecutable extends ConsultaCompilada {
  tiempoMaxMs: number;
}

/** Ejecuta una consulta compilada en modo solo lectura. Lo implementa packages/db. */
export type EjecutorBaseDatos = (consulta: ConsultaEjecutable) => Promise<Array<Record<string, unknown>>>;

const codificador = new TextEncoder();
const bytesDe = (valor: unknown): number =>
  codificador.encode(JSON.stringify(valor, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v)) ?? "null").byteLength;

/** Recorta filas (búsqueda binaria) hasta que el resultado cabe en `tope` bytes. */
export function recortarPorBytes(tabla: string, filas: Array<Record<string, unknown>>, tope: number): ResultadoBaseDatos {
  const completo: ResultadoBaseDatos = { tabla, filas, truncado: false };
  if (bytesDe(completo) <= tope) return completo;
  let bajo = 0;
  let alto = filas.length;
  while (bajo < alto) {
    const medio = Math.ceil((bajo + alto) / 2);
    if (bytesDe({ tabla, filas: filas.slice(0, medio), truncado: true }) <= tope) bajo = medio;
    else alto = medio - 1;
  }
  return { tabla, filas: filas.slice(0, bajo), truncado: true };
}

interface EntradaProveedor {
  def: ToolDefinition;
  tabla: TablaBd;
}

export interface OpcionesProveedorBaseDatos {
  config: ConfigBaseDatos;
  /** Introspección de la base en el momento de crear el proveedor. */
  inspeccion: InspeccionBd;
  ejecutar: EjecutorBaseDatos;
  maxResultBytes?: number;
}

/**
 * Proveedor de las herramientas de una fuente de base de datos. Las tablas sin herramienta (por
 * problemas de la inspección) no se registran. Cada llamada: valida argumentos, compila a SQL
 * parametrizado, ejecuta en solo lectura con el tiempo de la configuración y aplica el tope de filas
 * y de bytes. El resultado es dato no confiable (lo marca el registro).
 */
export function crearProveedorBaseDatos(opciones: OpcionesProveedorBaseDatos): ToolProvider<ContextoBaseDatos, ResultadoBaseDatos> {
  const { config, inspeccion, ejecutar } = opciones;
  const maxResultBytes = opciones.maxResultBytes ?? LIMITE_BYTES_BD;
  const generadas = generarHerramientasBaseDatos(config, inspeccion);
  const entradas = new Map<string, EntradaProveedor>();

  for (const herramienta of generadas.herramientas) {
    const tabla = config.tablas.find((t) => idHerramientaBd(t.nombre) === herramienta.id);
    if (!tabla) continue;
    const def = ToolDefinition.parse({
      id: herramienta.id,
      origen: "base_datos",
      descripcion: herramienta.descripcion ?? `Busca filas de ${tabla.nombre}`,
      inputSchema: herramienta.inputSchema,
      readOnly: true,
      timeoutMs: config.tiempoMaxMs,
      maxResultBytes,
    });
    entradas.set(def.id, { def, tabla });
  }

  return {
    origen: "base_datos",
    list: () => [...entradas.values()].map((e) => e.def),

    async call(id, args, ctx): Promise<RegistryOutcome<ResultadoBaseDatos>> {
      const entrada = entradas.get(id);
      if (!entrada) return { ok: false, code: "UNKNOWN_TOOL", message: "Herramienta no registrada" };

      // Defensa en profundidad: el registro ya valida, pero el proveedor no depende de que lo haga.
      if (validateAgainstSchema(entrada.def.inputSchema, args).length > 0) {
        return { ok: false, code: "INVALID_ARGUMENTS", message: `Argumentos no válidos para ${id}` };
      }
      if (entrada.tabla.tieneOrganizationId && !ctx.organizationId) {
        return { ok: false, code: "CONTEXTO_INCOMPLETO", message: "Falta la organización del contexto" };
      }

      const consulta = compilarBusqueda(config, entrada.tabla, args as Record<string, unknown>, ctx.organizationId);
      const filas = await ejecutar({ ...consulta, tiempoMaxMs: config.tiempoMaxMs });
      const tope = limiteDeTabla(config, entrada.tabla);
      const acotadas = filas.slice(0, tope);
      return { ok: true, value: recortarPorBytes(entrada.tabla.nombre, acotadas, maxResultBytes) };
    },
  };
}
