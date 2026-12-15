/*
 * Grupo `flujos`: listar, ver y publicar flujos. La validación (ciclos, agentes con versión
 * publicada, herramientas activas) la hace el caso de uso de core; esta capa solo la presenta.
 */
import { CliError, EXIT, type Resultado } from "../cli";
import type { Dependencias } from "../contexto";
import { crearFlujo, publicarVersionFlujo } from "../../../packages/core/src/agents-admin/flujos";
import { AgentesAdminError } from "../../../packages/core/src/agents-admin/errors";
import { activarFlujo } from "../../../apps/web/src/app/agentes/service";
import type { TrazaPrueba } from "../../../apps/web/src/lib/ai/flujos";
import { ok, opcionTexto, requerirOpcion, rutaDe, leerJson, type EntradaAccion } from "./comun";

export async function ejecutarFlujos(accion: string, entrada: EntradaAccion, deps: Dependencias): Promise<Resultado> {
  switch (accion) {
    case "listar":
      return listar(deps);
    case "ver":
      return ver(entrada, deps);
    case "publicar":
      return publicar(entrada, deps);
    case "activo":
      return activo(deps);
    case "activar":
      return activar(entrada, deps);
    case "desactivar":
      return desactivar(deps);
    case "probar":
      return probar(entrada, deps);
    default:
      throw new CliError("USO", `Acción desconocida: ${accion}`, EXIT.USO);
  }
}

async function listar(deps: Dependencias): Promise<Resultado> {
  const registros = await deps.admin.flows.list(deps.organizationId);
  const filas = await Promise.all(
    registros.map(async (r) => ({ registro: r, publicada: await deps.admin.flows.getPublishedVersion(deps.organizationId, r.id) })),
  );
  const objetos = filas.map(({ registro, publicada }) => ({
    tipo: "flujo",
    slug: registro.slug,
    nombre: registro.name,
    version: publicada?.version ?? null,
  }));
  const lineas = filas.map(({ registro, publicada }) =>
    `${registro.slug ?? "(sin slug)"}  ${registro.name}  ${publicada ? `v${publicada.version}` : "sin versión publicada"}`,
  );
  if (lineas.length === 0) lineas.push("No hay flujos. Publica uno con: pnpm agentes flujos publicar --archivo <ruta.json>");
  return ok(lineas, objetos);
}

async function ver(entrada: EntradaAccion, deps: Dependencias): Promise<Resultado> {
  const slug = entrada.posicionales[0] as string;
  const registro = (await deps.admin.flows.list(deps.organizationId)).find((r) => r.slug === slug);
  if (!registro) throw new CliError("FLUJO_NO_ENCONTRADO", `Flujo no encontrado: ${slug}`, EXIT.NO_ENCONTRADO);
  const publicada = await deps.admin.flows.getPublishedVersion(deps.organizationId, registro.id);
  if (!publicada) throw new CliError("VERSION_NO_PUBLICADA", `El flujo ${slug} no tiene versión publicada`, EXIT.NO_ENCONTRADO);
  return ok(
    [JSON.stringify(publicada.graph, null, 2)],
    [{ tipo: "flujo", slug, nombre: registro.name, version: publicada.version, definicion: publicada.graph }],
  );
}

async function publicar(entrada: EntradaAccion, deps: Dependencias): Promise<Resultado> {
  const documento = await leerJson(deps, rutaDe(entrada));
  const slug = typeof (documento as { id?: unknown } | null)?.id === "string" ? (documento as { id: string }).id : null;
  const opciones = { createdByMembershipId: deps.membershipId };

  const existe = slug !== null && (await deps.admin.flows.list(deps.organizationId)).some((r) => r.slug === slug);
  const publicacion = existe && slug !== null
    ? await publicarVersionFlujo(deps.organizationId, slug, documento, deps.admin, opciones)
    : await crearFlujo(deps.organizationId, documento, deps.admin, opciones);

  const linea = publicacion.creada
    ? `Flujo ${publicacion.id}: versión ${publicacion.version} publicada.`
    : `Flujo ${publicacion.id}: sin cambios. La versión ${publicacion.version} ya era la publicada.`;
  return ok(
    [linea],
    [{ tipo: "flujo", slug: publicacion.id, version: publicacion.version, creada: publicacion.creada, contentHash: publicacion.contentHash }],
  );
}

/* ------------------------------------------------------------------ */
/*  Flujo activo y prueba                                              */
/* ------------------------------------------------------------------ */

async function activo(deps: Dependencias): Promise<Resultado> {
  const slug = await deps.motorFlujos.activo();
  const lineas = [slug === null ? "No hay flujo activo: responde el pipeline E9." : `Flujo activo: ${slug} (responde como borrador).`];
  return ok(lineas, [{ tipo: "flujo_activo", slug }]);
}

/** Marca un flujo publicado como activo. Solo se admite un flujo con versión publicada. */
async function activar(entrada: EntradaAccion, deps: Dependencias): Promise<Resultado> {
  const slug = entrada.posicionales[0] as string;
  let version: number;
  try {
    // Misma regla que la pantalla /agentes: el caso de uso vive en apps/web/src/app/agentes/service.ts.
    ({ version } = await activarFlujo({ organizationId: deps.organizationId, flows: deps.admin.flows, motor: deps.motorFlujos }, slug));
  } catch (error) {
    if (error instanceof AgentesAdminError && error.codigo === "FLUJO_NO_ENCONTRADO") {
      throw new CliError("FLUJO_NO_ENCONTRADO", `Flujo no encontrado: ${slug}`, EXIT.NO_ENCONTRADO);
    }
    if (error instanceof AgentesAdminError && error.codigo === "VERSION_NO_PUBLICADA") {
      throw new CliError("VERSION_NO_PUBLICADA", `El flujo ${slug} no tiene versión publicada`, EXIT.VALIDACION);
    }
    throw error;
  }
  return ok([`Flujo activo: ${slug} (v${version}). Sus respuestas irán como borrador.`], [{ tipo: "flujo_activo", slug, version }]);
}

async function desactivar(deps: Dependencias): Promise<Resultado> {
  await deps.motorFlujos.desactivar();
  return ok(["Sin flujo activo: responde el pipeline E9."], [{ tipo: "flujo_activo", slug: null }]);
}

/**
 * Ejecuta el flujo publicado contra un mensaje de ejemplo. No escribe conversaciones ni envía; llama al
 * proveedor real con la clave guardada (modelo barato o el indicado con --modelo).
 */
async function probar(entrada: EntradaAccion, deps: Dependencias): Promise<Resultado> {
  const slug = entrada.posicionales[0] as string;
  const mensaje = requerirOpcion(entrada.opciones, "mensaje");
  if (mensaje.trim() === "") throw new CliError("USO", "El mensaje de prueba no puede estar vacío", EXIT.USO);
  const traza = await deps.motorFlujos.probar({
    slug,
    mensaje,
    modelo: opcionTexto(entrada.opciones, "modelo"),
    conexion: opcionTexto(entrada.opciones, "conexion"),
  });
  return ok(formatoTraza(traza), [{ tipo: "prueba_flujo", ...trazaJson(traza) }]);
}

/** La traza con el coste como cadena (bigint no cabe en JSON). */
function trazaJson(traza: TrazaPrueba): Record<string, unknown> {
  return { ...traza, coste: { microUsd: traza.coste.microUsd.toString(), usdEstimado: traza.coste.usdEstimado } };
}

const RECORTE = 400;
const recortar = (texto: string): string => (texto.length > RECORTE ? `${texto.slice(0, RECORTE)}…` : texto);

/** Texto legible de la traza: recorrido, entrada y salida de cada nodo, herramientas, validador y coste. */
export function formatoTraza(traza: TrazaPrueba): string[] {
  const lineas: string[] = [];
  lineas.push(`Flujo ${traza.flujo.slug} v${traza.flujo.version}. Modelo ${traza.modelo.modelo} (conexión ${traza.modelo.conexion}).`);
  lineas.push(`Mensaje de prueba: ${JSON.stringify(traza.mensaje)}`);
  lineas.push(`Recorrido: ${traza.recorrido.join(" -> ") || "(ninguno)"}`);
  for (const nodo of traza.nodos) {
    lineas.push(`Nodo ${nodo.nodo} (agente ${nodo.agente}):`);
    lineas.push(`  entrada: ${recortar(nodo.entrada.replace(/\n/g, " | "))}`);
    lineas.push(`  salida: ${nodo.salida === null ? "(sin salida)" : JSON.stringify(nodo.salida)}`);
  }
  for (const arista of traza.aristas) lineas.push(`Arista tomada: ${arista.desde} -> ${arista.hacia}`);
  for (const h of traza.herramientas) {
    lineas.push(`Herramienta ${h.herramienta} en ${h.nodo}: ${h.ok ? "ok" : `error ${h.codigo ?? ""}`}`);
  }
  for (const omitida of traza.herramientasOmitidas) lineas.push(`Herramienta omitida ${omitida.origen}: ${omitida.motivo}`);
  if (traza.hallazgos.length === 0) lineas.push("Validador: sin hallazgos.");
  else for (const h of traza.hallazgos) lineas.push(`Validador: ${h.regla} (${h.severidad}).`);
  lineas.push(traza.ok ? `Respuesta: ${traza.respuesta ?? ""}` : `Fallo: ${traza.fallo?.codigo ?? "?"}${traza.fallo?.nodoId ? ` en ${traza.fallo.nodoId}` : ""}. ${traza.fallo?.mensaje ?? ""}`);
  lineas.push(`Coste estimado: ${traza.coste.usdEstimado.toFixed(6)} USD.`);
  lineas.push("Prueba sin envío: no se escribió en conversaciones ni se envió nada.");
  return lineas;
}
