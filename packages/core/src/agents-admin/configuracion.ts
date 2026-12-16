import { z } from "zod";
import type { AgentDefinition, FlowDefinition } from "@agency/contracts";
import { AgentesAdminError, type ProblemaAgentes } from "./errors";
import { canonicalJson, contentHash } from "./hash";
import { definicionesDisponibles, indexarAgentes, indexarFlujos } from "./indice";
import type { AgentesAdminDeps } from "./ports";
import { cargarRegistro, type RegistroOrganizacion } from "./registro";
import { crearAgente, parsearAgente, problemasDeHerramientas, publicarVersionAgente } from "./agentes";
import { crearFlujo, parsearFlujo, problemasDeFlujo, publicarVersionFlujo } from "./flujos";
import { FuenteEntrada, registrarFuente } from "./fuentes";

/*
 * Configuración declarativa: un documento con agentes, flujos y fuentes se compara con el estado
 * actual y produce un plan. El plan es el modo por defecto (dry-run): solo lee. Aplicar exige un
 * plan sin errores. Un documento aplicado dos veces no crea versiones nuevas: la comparación es
 * por hash de contenido.
 */

const DocumentoConfiguracion = z.object({
  agentes: z.array(z.unknown()).max(200).default([]),
  flujos: z.array(z.unknown()).max(200).default([]),
  fuentes: z.array(z.unknown()).max(50).default([]),
});

export type ModoConfiguracion = "dry-run" | "aplicar";
export type TipoElementoConfiguracion = "agente" | "flujo" | "fuente";
export type AccionConfiguracion = "crear" | "nueva_version" | "actualizar" | "sin_cambios" | "error";

export interface AccionPlan {
  tipo: TipoElementoConfiguracion;
  /** Slug del agente, flujo o nombre de la fuente. */
  id: string;
  accion: AccionConfiguracion;
  /** Versión que quedará publicada (agentes y flujos). null en fuentes y en errores. */
  version: number | null;
  problemas: ProblemaAgentes[];
}

export interface PlanConfiguracion {
  modo: ModoConfiguracion;
  acciones: AccionPlan[];
  tieneErrores: boolean;
  /** true solo si el modo es "aplicar" y el plan se ejecutó. */
  ejecutado: boolean;
}

export interface OpcionesAplicacion {
  /** Por defecto "dry-run": no escribe nada. */
  modo?: ModoConfiguracion;
  createdByMembershipId?: string | null;
}

/** Elemento del plan con cambios, listo para ejecutar con los casos de uso individuales. */
interface Pendiente {
  tipo: TipoElementoConfiguracion;
  id: string;
  accion: AccionConfiguracion;
  entrada: unknown;
}

interface PlanInterno {
  plan: PlanConfiguracion;
  pendientes: Pendiente[];
}

function idDe(entrada: unknown): string {
  if (entrada && typeof entrada === "object" && typeof (entrada as { id?: unknown }).id === "string") {
    return (entrada as { id: string }).id;
  }
  return "(sin id)";
}

function error(tipo: TipoElementoConfiguracion, id: string, problemas: ProblemaAgentes[]): AccionPlan {
  return { tipo, id, accion: "error", version: null, problemas };
}

/** Qué hacer con un elemento según su versión publicada actual y el hash del contenido nuevo. */
function clasificar(
  existe: boolean,
  publicada: { version: number; contentHash: string } | null,
  hash: string,
): { accion: AccionConfiguracion; version: number } {
  if (!existe) return { accion: "crear", version: 1 };
  if (!publicada) return { accion: "nueva_version", version: 1 };
  if (publicada.contentHash === hash) return { accion: "sin_cambios", version: publicada.version };
  return { accion: "nueva_version", version: publicada.version + 1 };
}

function problemasDeError(e: unknown): ProblemaAgentes[] {
  if (e instanceof AgentesAdminError) {
    return Array.isArray(e.detalles) ? (e.detalles as ProblemaAgentes[]) : [{ codigo: e.codigo, mensaje: e.message }];
  }
  throw e;
}

async function planificar(organizationId: string, entrada: unknown, deps: AgentesAdminDeps): Promise<PlanInterno> {
  const documento = DocumentoConfiguracion.safeParse(entrada);
  if (!documento.success) {
    const problemas: ProblemaAgentes[] = documento.error.issues.map((i) => ({
      codigo: "CONFIGURACION_INVALIDA",
      mensaje: `${i.path.map(String).join(".") || "(raíz)"}: ${i.message}`,
    }));
    throw new AgentesAdminError("CONFIGURACION_INVALIDA", "El documento de configuración no tiene la forma esperada", problemas);
  }
  const doc = documento.data;

  const registro: RegistroOrganizacion = await cargarRegistro(organizationId, deps.tools);
  const indiceAgentes = await indexarAgentes(organizationId, deps.agents);
  const indiceFlujos = await indexarFlujos(organizationId, deps.flows);

  const acciones: AccionPlan[] = [];
  const pendientes: Pendiente[] = [];

  // Agentes. Los válidos se usan también para validar los flujos del mismo documento.
  const definidosEnDocumento = new Map<string, AgentDefinition>();
  const idsAgentes = new Set<string>();
  for (const raw of doc.agentes) {
    const id = idDe(raw);
    if (idsAgentes.has(id)) {
      acciones.push(error("agente", id, [{ codigo: "AGENTE_DUPLICADO", mensaje: `El agente ${id} aparece dos veces` }]));
      continue;
    }
    idsAgentes.add(id);
    let definicion: AgentDefinition;
    try {
      definicion = parsearAgente(raw);
    } catch (e) {
      acciones.push(error("agente", id, problemasDeError(e)));
      continue;
    }
    definidosEnDocumento.set(definicion.id, definicion);

    const problemas = problemasDeHerramientas(definicion.herramientas, registro);
    if (problemas.length > 0) {
      acciones.push(error("agente", id, problemas));
      continue;
    }
    const existente = indiceAgentes.get(definicion.id);
    const { accion, version } = clasificar(!!existente, existente?.publicada ?? null, contentHash(definicion));
    acciones.push({ tipo: "agente", id, accion, version, problemas: [] });
    if (accion !== "sin_cambios") pendientes.push({ tipo: "agente", id, accion, entrada: raw });
  }

  // Flujos: los agentes disponibles son los publicados más los válidos del documento.
  const disponibles = definicionesDisponibles(indiceAgentes);
  for (const [slug, definicion] of definidosEnDocumento) disponibles.set(slug, definicion);

  const idsFlujos = new Set<string>();
  for (const raw of doc.flujos) {
    const id = idDe(raw);
    if (idsFlujos.has(id)) {
      acciones.push(error("flujo", id, [{ codigo: "FLUJO_DUPLICADO", mensaje: `El flujo ${id} aparece dos veces` }]));
      continue;
    }
    idsFlujos.add(id);
    let definicion: FlowDefinition;
    try {
      definicion = parsearFlujo(raw);
    } catch (e) {
      acciones.push(error("flujo", id, problemasDeError(e)));
      continue;
    }
    const problemas = problemasDeFlujo(definicion, disponibles, registro);
    if (problemas.length > 0) {
      acciones.push(error("flujo", id, problemas));
      continue;
    }
    const existente = indiceFlujos.get(definicion.id);
    const { accion, version } = clasificar(!!existente, existente?.publicada ?? null, contentHash(definicion));
    acciones.push({ tipo: "flujo", id, accion, version, problemas: [] });
    if (accion !== "sin_cambios") pendientes.push({ tipo: "flujo", id, accion, entrada: raw });
  }

  // Fuentes: se comparan por tipo, configuración y habilitación (las herramientas no van en el documento).
  const nombresFuentes = new Set<string>();
  for (const raw of doc.fuentes) {
    const id = raw && typeof raw === "object" && typeof (raw as { name?: unknown }).name === "string" ? (raw as { name: string }).name : "(sin nombre)";
    if (nombresFuentes.has(id)) {
      acciones.push(error("fuente", id, [{ codigo: "FUENTE_INVALIDA", mensaje: `La fuente ${id} aparece dos veces` }]));
      continue;
    }
    nombresFuentes.add(id);
    const fuente = FuenteEntrada.safeParse(raw);
    if (!fuente.success) {
      const primero = fuente.error.issues[0];
      acciones.push(
        error("fuente", id, [
          { codigo: "FUENTE_INVALIDA", mensaje: `${primero?.path.map(String).join(".") ?? ""} ${primero?.message ?? ""}`.trim() },
        ]),
      );
      continue;
    }
    const datos = fuente.data;
    const existente = registro.fuentes.find((f) => f.source.name === datos.name);
    let accion: AccionConfiguracion = "crear";
    if (existente) {
      const iguales =
        existente.source.kind === datos.kind &&
        canonicalJson(existente.source.config) === canonicalJson(datos.config) &&
        existente.source.enabled === (datos.enabled ?? true);
      accion = iguales ? "sin_cambios" : "actualizar";
    }
    acciones.push({ tipo: "fuente", id: datos.name, accion, version: null, problemas: [] });
    if (accion !== "sin_cambios") pendientes.push({ tipo: "fuente", id: datos.name, accion, entrada: raw });
  }

  const tieneErrores = acciones.some((a) => a.accion === "error");
  return { plan: { modo: "dry-run", acciones, tieneErrores, ejecutado: false }, pendientes };
}

/** Calcula el plan sin escribir nada. */
export async function planificarConfiguracion(organizationId: string, documento: unknown, deps: AgentesAdminDeps): Promise<PlanConfiguracion> {
  const { plan } = await planificar(organizationId, documento, deps);
  return plan;
}

/** Publicación común a todos los elementos del documento. */
type Publicacion = { createdByMembershipId: string | null };

/** Escribe un elemento pendiente con los casos de uso individuales (que re-comprueban dentro de la unidad). */
async function escribirElemento(organizationId: string, pendiente: Pendiente, deps: AgentesAdminDeps, publicacion: Publicacion): Promise<void> {
  if (pendiente.tipo === "fuente") {
    await registrarFuente(organizationId, pendiente.entrada, deps);
  } else if (pendiente.tipo === "agente") {
    if (pendiente.accion === "crear") await crearAgente(organizationId, pendiente.entrada, deps, publicacion);
    else await publicarVersionAgente(organizationId, pendiente.id, pendiente.entrada, deps, publicacion);
  } else if (pendiente.accion === "crear") {
    await crearFlujo(organizationId, pendiente.entrada, deps, publicacion);
  } else {
    await publicarVersionFlujo(organizationId, pendiente.id, pendiente.entrada, deps, publicacion);
  }
}

/**
 * Error que identifica el elemento que falló. Lleva la causa (código o mensaje) en `detalles`, para
 * que la CLI muestre qué elemento es. El cierre del mensaje depende de si hubo transacción.
 */
function elementoFallido(pendiente: Pendiente, causa: unknown, transaccional: boolean): AgentesAdminError {
  const motivo = causa instanceof Error ? causa.message : "error desconocido";
  const codigoCausa = causa instanceof AgentesAdminError ? causa.codigo : null;
  const cierre = transaccional
    ? "Se ha revertido todo: no queda nada escrito."
    : "El almacén no admite transacciones: lo escrito antes de este elemento puede quedar.";
  return new AgentesAdminError(
    "APLICACION_FALLIDA",
    `Falló ${pendiente.tipo} ${pendiente.id}; el documento no se ha aplicado completo. ${cierre}`,
    [
      {
        codigo: "APLICACION_FALLIDA",
        mensaje: `${pendiente.tipo} ${pendiente.id}: ${motivo}`,
        detalles: { tipo: pendiente.tipo, id: pendiente.id, accion: pendiente.accion, causa: codigoCausa },
      },
    ],
  );
}

/**
 * Aplica un documento. Por defecto solo devuelve el plan (dry-run). En modo "aplicar" lanza
 * CONFIGURACION_CON_ERRORES si el plan tiene errores, sin escribir nada. Las escrituras van en
 * orden (fuentes, agentes, flujos). Si hay unidad de trabajo, todas van en una transacción: un
 * fallo revierte el documento entero. Si un elemento falla, se lanza APLICACION_FALLIDA con ese
 * elemento. Aplicar de nuevo no duplica versiones: cada caso de uso compara por hash dentro de la
 * unidad.
 */
export async function aplicarConfiguracion(
  organizationId: string,
  documento: unknown,
  deps: AgentesAdminDeps,
  opciones: OpcionesAplicacion = {},
): Promise<PlanConfiguracion> {
  const modo = opciones.modo ?? "dry-run";
  const { plan, pendientes } = await planificar(organizationId, documento, deps);
  const salida: PlanConfiguracion = { ...plan, modo };
  if (modo === "dry-run") return salida;
  if (plan.tieneErrores) {
    throw new AgentesAdminError("CONFIGURACION_CON_ERRORES", "El plan tiene errores; no se ha aplicado nada", salida);
  }

  const publicacion: Publicacion = { createdByMembershipId: opciones.createdByMembershipId ?? null };
  const transaccional = deps.unidad !== undefined;
  const escribirTodo = async (puertos: AgentesAdminDeps): Promise<void> => {
    for (const tipo of ["fuente", "agente", "flujo"] as const) {
      for (const pendiente of pendientes.filter((p) => p.tipo === tipo)) {
        try {
          await escribirElemento(organizationId, pendiente, puertos, publicacion);
        } catch (error) {
          throw elementoFallido(pendiente, error, transaccional);
        }
      }
    }
  };

  if (deps.unidad) await deps.unidad.ejecutar(organizationId, escribirTodo);
  else await escribirTodo(deps);
  return { ...salida, ejecutado: true };
}
