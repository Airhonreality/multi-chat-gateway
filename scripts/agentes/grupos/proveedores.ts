/*
 * Grupo `proveedores`: lista conexiones de IA, prueba su clave y lista sus modelos. Las conexiones se
 * leen de los ajustes de la app; las claves nunca se leen en claro fuera del servicio de ajustes.
 */
import { CliError, EXIT, type Resultado } from "../cli";
import type { Dependencias } from "../contexto";
import { filterModels, formatContext, formatUsdPerMillion } from "../../../apps/web/src/app/ajustes/ia/models-filter";
import { ok, opcionTexto, type EntradaAccion } from "./comun";

export async function ejecutarProveedores(accion: string, entrada: EntradaAccion, deps: Dependencias): Promise<Resultado> {
  switch (accion) {
    case "listar":
      return listar(deps);
    case "probar":
      return probar(entrada, deps);
    case "modelos":
      return modelos(entrada, deps);
    default:
      throw new CliError("USO", `Acción desconocida: ${accion}`, EXIT.USO);
  }
}

async function listar(deps: Dependencias): Promise<Resultado> {
  const [conexiones, ajustes] = await Promise.all([deps.proveedores.conexiones(), deps.proveedores.ajustes()]);
  const objetos = conexiones.map((c) => ({
    tipo: "proveedor",
    id: c.id,
    nombre: c.name,
    preset: c.preset,
    baseUrl: c.baseUrl,
    secreto: c.secretName,
    activa: c.id === ajustes.connectionId,
  }));
  const lineas =
    conexiones.length === 0
      ? ["No hay conexiones de proveedor guardadas."]
      : conexiones.map((c) => {
          const marca = c.id === ajustes.connectionId ? "*" : " ";
          return `${marca} ${c.id}  ${c.name}  (${c.preset})  ${c.baseUrl}  secreto: ${c.secretName}`;
        });
  if (objetos.some((o) => o.activa)) lineas.push("", "* conexión activa para el motor de IA.");
  return ok(lineas, objetos);
}

async function exigirConexion(deps: Dependencias, id: string): Promise<void> {
  const conexiones = await deps.proveedores.conexiones();
  if (!conexiones.some((c) => c.id === id)) {
    throw new CliError("CONEXION_NO_ENCONTRADA", `No existe una conexión de proveedor con id ${id}`, EXIT.NO_ENCONTRADO);
  }
}

async function probar(entrada: EntradaAccion, deps: Dependencias): Promise<Resultado> {
  const id = entrada.posicionales[0] as string;
  await exigirConexion(deps, id);
  const modelo = opcionTexto(entrada.opciones, "modelo");
  const resultado = await deps.proveedores.probar(id, modelo);
  if (!resultado.ok) throw new CliError("PROVEEDOR_NO_RESPONDE", resultado.error, EXIT.INFRAESTRUCTURA);
  return ok([resultado.detail], [{ tipo: "prueba", conexion: id, resultado: "ok", detalle: resultado.detail }]);
}

async function modelos(entrada: EntradaAccion, deps: Dependencias): Promise<Resultado> {
  const id = entrada.posicionales[0] as string;
  await exigirConexion(deps, id);
  const lista = await deps.proveedores.modelos(id);
  if (!lista.ok) throw new CliError("PROVEEDOR_NO_RESPONDE", lista.error, EXIT.INFRAESTRUCTURA);

  const filtrados = filterModels(lista.modelos, {
    query: opcionTexto(entrada.opciones, "buscar") ?? "",
    onlyWithTools: entrada.opciones["con-herramientas"] === true,
  });
  const objetos = filtrados.map((m) => ({
    tipo: "modelo",
    conexion: id,
    id: m.id,
    nombre: m.name,
    contextoTokens: m.contextLength,
    precioEntradaUsdPorMTok: m.inputUsdPerMTok,
    precioSalidaUsdPorMTok: m.outputUsdPerMTok,
    herramientas: m.supportsTools,
  }));
  const lineas = filtrados.map(
    (m) =>
      `${m.id}  contexto: ${formatContext(m.contextLength)}  entrada: ${formatUsdPerMillion(m.inputUsdPerMTok)}  salida: ${formatUsdPerMillion(m.outputUsdPerMTok)}  herramientas: ${m.supportsTools ? "sí" : "no"}`,
  );
  if (filtrados.length === 0) lineas.push(`Ningún modelo de ${lista.nombre} coincide con el filtro.`);
  return ok(lineas, objetos);
}
