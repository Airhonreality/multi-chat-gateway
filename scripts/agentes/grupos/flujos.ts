/*
 * Grupo `flujos`: listar, ver y publicar flujos. La validación (ciclos, agentes con versión
 * publicada, herramientas activas) la hace el caso de uso de core; esta capa solo la presenta.
 */
import { CliError, EXIT, type Resultado } from "../cli";
import type { Dependencias } from "../contexto";
import { crearFlujo, publicarVersionFlujo } from "../../../packages/core/src/agents-admin/flujos";
import { ok, rutaDe, leerJson, type EntradaAccion } from "./comun";

export async function ejecutarFlujos(accion: string, entrada: EntradaAccion, deps: Dependencias): Promise<Resultado> {
  switch (accion) {
    case "listar":
      return listar(deps);
    case "ver":
      return ver(entrada, deps);
    case "publicar":
      return publicar(entrada, deps);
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
