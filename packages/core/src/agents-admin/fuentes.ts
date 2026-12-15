import { JsonSchemaNode, ToolId } from "@agency/contracts";
import { z } from "zod";
import { AgentesAdminError, lanzarProblemas } from "./errors";
import type {
  AgentesAdminDeps,
  FuenteConHerramientas,
  HerramientaDescubierta,
  HerramientaFuenteRegistro,
  McpDiscoveryPort,
} from "./ports";
import {
  CAMPO_CONEXION_BD,
  ConfigBaseDatos,
  generarHerramientasBaseDatos,
  problemasDeSoloLectura,
  type BaseDatosPort,
  type HerramientasBaseDatos,
  type InspeccionBd,
} from "./base-datos";


/*
 * Fuentes de herramientas (MCP, base de datos, HTTP) y habilitación de sus herramientas.
 * Guardar una fuente sustituye sus herramientas; por eso cada operación conserva las existentes
 * (y sus secretos) salvo lo que cambia explícitamente.
 */

/** Nombre de fuente: también es el segmento `<servidor>` de los ids `mcp.<servidor>.<nombre>`. */
export const NOMBRE_FUENTE = /^[a-z][a-z0-9_]{0,31}$/;

export const FuenteEntrada = z.object({
  name: z.string().regex(NOMBRE_FUENTE, "Usa minúsculas, dígitos y guion bajo, y empieza por letra"),
  kind: z.enum(["mcp", "base_datos", "http"]),
  config: z.record(z.string(), z.unknown()),
  enabled: z.boolean().optional(),
});
export type FuenteEntrada = z.infer<typeof FuenteEntrada>;

export interface FuenteGuardada {
  fuente: string;
  creada: boolean;
  herramientas: number;
}

export interface HerramientaRechazada {
  nombre: string;
  motivo: string;
}

export interface ResultadoDescubrimiento {
  fuente: string;
  herramientas: Array<{ id: string; readOnly: boolean; habilitada: boolean }>;
  /** Herramientas que el servidor publica y no se registran, con motivo. No se guardan. */
  rechazadas: HerramientaRechazada[];
}

/** Anotaciones de JSON Schema sin efecto en la validación; se quitan antes de validar. */
const ANOTACIONES = new Set(["$schema", "$id", "$comment", "title", "description", "examples", "default", "deprecated", "readOnly", "writeOnly"]);

/** Quita anotaciones de los nodos de un esquema. Los nombres de `properties` no se tocan. */
export function normalizarEsquema(nodo: unknown): unknown {
  if (!nodo || typeof nodo !== "object" || Array.isArray(nodo)) return nodo;
  const salida: Record<string, unknown> = {};
  for (const [clave, valor] of Object.entries(nodo)) {
    if (ANOTACIONES.has(clave)) continue;
    if (clave === "properties" && valor && typeof valor === "object") {
      salida[clave] = Object.fromEntries(Object.entries(valor).map(([nombre, sub]) => [nombre, normalizarEsquema(sub)]));
    } else if (clave === "items") {
      salida[clave] = normalizarEsquema(valor);
    } else {
      salida[clave] = valor;
    }
  }
  return salida;
}

type Evaluacion = { ok: true; schema: JsonSchemaNode } | { ok: false; motivo: string };

/**
 * Decide si una herramienta publicada se puede registrar. Sin lanzar: el motivo va al informe.
 * `prefijo` es el espacio de nombres que exige el origen: `mcp.<servidor>.` por defecto,
 * `base_datos.` para las fuentes de base de datos.
 */
export function evaluarHerramienta(
  herramienta: HerramientaDescubierta,
  servidor: string,
  yaVistas: Set<string>,
  prefijo: string = `mcp.${servidor}.`,
): Evaluacion {
  if (!ToolId.safeParse(herramienta.id).success) {
    return { ok: false, motivo: `identificador no válido para el registro: ${herramienta.id}` };
  }
  if (!herramienta.id.startsWith(prefijo)) {
    return { ok: false, motivo: "el identificador no pertenece al servidor de la fuente" };
  }
  if (yaVistas.has(herramienta.id)) return { ok: false, motivo: "nombre repetido en el servidor" };

  const esquema = JsonSchemaNode.safeParse(normalizarEsquema(herramienta.inputSchema));
  if (!esquema.success) {
    const primero = esquema.error.issues[0];
    const donde = primero?.path.length ? primero.path.map(String).join(".") : "(raíz)";
    return { ok: false, motivo: `esquema no soportado en ${donde}: ${primero?.message ?? "forma no válida"}` };
  }
  if (esquema.data.type !== "object") return { ok: false, motivo: "la raíz del esquema debe ser de tipo object" };
  return { ok: true, schema: esquema.data };
}

/** Forma de una herramienta al guardar la fuente (sin el id de registro). */
interface HerramientaParaGuardar {
  toolId: string;
  inputSchema: JsonSchemaNode;
  readOnly: boolean;
  enabled: boolean;
}

function aEntradaHerramienta(herramienta: HerramientaFuenteRegistro): HerramientaParaGuardar {
  return { toolId: herramienta.toolId, inputSchema: herramienta.inputSchema, readOnly: herramienta.readOnly, enabled: herramienta.enabled };
}

/**
 * Crea o actualiza una fuente. Conserva sus herramientas y sus referencias a secretos. No
 * redescubre herramientas: eso es `descubrirHerramientas`.
 */
export async function registrarFuente(
  organizationId: string,
  entrada: unknown,
  deps: Pick<AgentesAdminDeps, "tools">,
): Promise<FuenteGuardada> {
  const datos = parsearFuente(entrada);
  if (datos.kind === "base_datos") {
    // Su registro verifica la conexión (solo lectura, lista blanca): va por registrarFuenteBaseDatos.
    throw new AgentesAdminError("FUENTE_INVALIDA", "Las fuentes base_datos se registran con fuente-bd-registrar");
  }
  const existente = await deps.tools.getSource(organizationId, datos.name);
  if (existente && existente.source.kind !== datos.kind && existente.tools.length > 0) {
    throw new AgentesAdminError("FUENTE_INVALIDA", `No se puede cambiar el tipo de la fuente ${datos.name} con herramientas registradas`);
  }
  const guardada = await deps.tools.saveSource(organizationId, {
    name: datos.name,
    kind: datos.kind,
    config: datos.config,
    secretRefs: existente?.source.secretRefs ?? [],
    enabled: datos.enabled ?? existente?.source.enabled ?? true,
    tools: existente ? existente.tools.map(aEntradaHerramienta) : [],
  });
  return { fuente: datos.name, creada: !existente, herramientas: guardada.tools.length };
}

function parsearFuente(entrada: unknown): FuenteEntrada {
  const resultado = FuenteEntrada.safeParse(entrada);
  if (!resultado.success) {
    const primero = resultado.error.issues[0];
    throw new AgentesAdminError("FUENTE_INVALIDA", `Fuente no válida: ${primero?.path.map(String).join(".") ?? ""} ${primero?.message ?? ""}`.trim());
  }
  return resultado.data;
}

/**
 * Consulta el servidor de una fuente MCP y sustituye sus herramientas. Si el descubrimiento falla,
 * no se escribe nada: la fuente queda como estaba. Las herramientas no de solo lectura se guardan
 * deshabilitadas. Las que core no puede registrar se devuelven en `rechazadas`.
 */
export async function descubrirHerramientas(
  organizationId: string,
  fuenteId: string,
  deps: Pick<AgentesAdminDeps, "tools"> & { discovery: McpDiscoveryPort; bd?: BaseDatosPort },
): Promise<ResultadoDescubrimiento> {
  const existente = await deps.tools.getSource(organizationId, fuenteId);
  if (!existente) throw new AgentesAdminError("FUENTE_NO_ENCONTRADA", `Fuente no encontrada: ${fuenteId}`);

  const rechazadas: HerramientaRechazada[] = [];
  let listado: HerramientaDescubierta[];
  let prefijo: string;
  if (existente.source.kind === "mcp") {
    try {
      listado = await deps.discovery.descubrir({ name: fuenteId, kind: "mcp", config: existente.source.config });
    } catch {
      // El mensaje original puede traer datos de conexión: no se reenvía.
      throw new AgentesAdminError("FUENTE_DESCUBRIMIENTO_FALLIDO", `No se pudo consultar el servidor de la fuente ${fuenteId}`);
    }
    prefijo = `mcp.${fuenteId}.`;
  } else if (existente.source.kind === "base_datos") {
    const generadas = await generarDesdeBaseDatos(organizationId, existente, deps.bd);
    listado = generadas.herramientas;
    rechazadas.push(...generadas.rechazadas);
    prefijo = "base_datos.";
  } else {
    throw new AgentesAdminError("FUENTE_INVALIDA", `Solo las fuentes MCP y base_datos admiten descubrimiento (${fuenteId} es ${existente.source.kind})`);
  }

  const previas = new Map(existente.tools.map((t) => [t.toolId, t]));
  const vistas = new Set<string>();
  const aceptadas: HerramientaParaGuardar[] = [];
  const resumen: ResultadoDescubrimiento["herramientas"] = [];

  for (const herramienta of listado) {
    const evaluacion = evaluarHerramienta(herramienta, fuenteId, vistas, prefijo);
    if (!evaluacion.ok) {
      rechazadas.push({ nombre: herramienta.id, motivo: evaluacion.motivo });
      continue;
    }
    vistas.add(herramienta.id);
    // Solo lectura: habilitada por defecto, o según lo que el operador dejó antes. Escritura: nunca habilitada.
    const habilitada = herramienta.readOnly ? (previas.get(herramienta.id)?.enabled ?? true) : false;
    aceptadas.push({ toolId: herramienta.id, inputSchema: evaluacion.schema, readOnly: herramienta.readOnly, enabled: habilitada });
    resumen.push({ id: herramienta.id, readOnly: herramienta.readOnly, habilitada });
  }

  await deps.tools.saveSource(organizationId, {
    name: fuenteId,
    kind: existente.source.kind,
    config: existente.source.config,
    secretRefs: existente.source.secretRefs,
    enabled: existente.source.enabled,
    tools: aceptadas,
  });
  return { fuente: fuenteId, herramientas: resumen, rechazadas };
}

/**
 * Introspección de la base y generación de herramientas para una fuente `base_datos`. Si la
 * conexión no es de solo lectura, lanza y no se guarda nada. Los errores de conexión no reenvían
 * el mensaje original (puede llevar datos de conexión).
 */
async function generarDesdeBaseDatos(
  organizationId: string,
  existente: FuenteConHerramientas,
  bd: BaseDatosPort | undefined,
): Promise<HerramientasBaseDatos> {
  if (!bd) throw new AgentesAdminError("FUENTE_INVALIDA", "Falta el puerto de base de datos para descubrir la fuente");
  const configuracion = ConfigBaseDatos.safeParse(existente.source.config);
  if (!configuracion.success) throw new AgentesAdminError("FUENTE_INVALIDA", `La configuración guardada de ${existente.source.name} no es válida`);
  const conexion = (existente.source.secretRefs as Array<{ campo?: unknown; secreto?: unknown }>).find((r) => r.campo === CAMPO_CONEXION_BD);
  if (typeof conexion?.secreto !== "string") throw new AgentesAdminError("FUENTE_INVALIDA", `La fuente ${existente.source.name} no tiene conexión`);

  let inspeccion: InspeccionBd;
  try {
    inspeccion = await bd.inspeccionar({
      organizationId,
      secreto: conexion.secreto,
      esquema: configuracion.data.esquema,
      tablas: configuracion.data.tablas.map((t) => t.nombre),
    });
  } catch {
    throw new AgentesAdminError("FUENTE_DESCUBRIMIENTO_FALLIDO", `No se pudo consultar la base de la fuente ${existente.source.name}`);
  }
  lanzarProblemas(problemasDeSoloLectura(inspeccion));
  return generarHerramientasBaseDatos(configuracion.data, inspeccion);
}

/** Habilita o deshabilita una herramienta de una fuente. Solo las de solo lectura pueden habilitarse. */
export async function cambiarHabilitacionHerramienta(
  organizationId: string,
  fuenteId: string,
  herramientaId: string,
  habilitar: boolean,
  deps: Pick<AgentesAdminDeps, "tools">,
): Promise<{ herramienta: string; habilitada: boolean }> {
  const existente = await deps.tools.getSource(organizationId, fuenteId);
  if (!existente) throw new AgentesAdminError("FUENTE_NO_ENCONTRADA", `Fuente no encontrada: ${fuenteId}`);
  const objetivo = existente.tools.find((t) => t.toolId === herramientaId);
  if (!objetivo) throw new AgentesAdminError("HERRAMIENTA_INEXISTENTE", `La herramienta ${herramientaId} no existe en la fuente ${fuenteId}`);
  if (habilitar && !objetivo.readOnly) {
    throw new AgentesAdminError(
      "HERRAMIENTA_NO_SOLO_LECTURA",
      `La herramienta ${herramientaId} no es de solo lectura y no se puede habilitar`,
    );
  }
  await deps.tools.saveSource(organizationId, {
    name: fuenteId,
    kind: existente.source.kind,
    config: existente.source.config,
    secretRefs: existente.source.secretRefs,
    enabled: existente.source.enabled,
    tools: existente.tools.map((t) => ({ ...aEntradaHerramienta(t), enabled: t.toolId === herramientaId ? habilitar : t.enabled })),
  });
  return { herramienta: herramientaId, habilitada: habilitar };
}

export function habilitarHerramienta(
  organizationId: string,
  fuenteId: string,
  herramientaId: string,
  deps: Pick<AgentesAdminDeps, "tools">,
) {
  return cambiarHabilitacionHerramienta(organizationId, fuenteId, herramientaId, true, deps);
}

export function deshabilitarHerramienta(
  organizationId: string,
  fuenteId: string,
  herramientaId: string,
  deps: Pick<AgentesAdminDeps, "tools">,
) {
  return cambiarHabilitacionHerramienta(organizationId, fuenteId, herramientaId, false, deps);
}
