/*
 * Grupo `herramientas`: fuentes MCP (registrar, listar, descubrir) y habilitación de sus herramientas.
 * Las reglas (solo lectura, fuente existente, descubrimiento atómico) las aplica core; aquí se valida
 * la forma del archivo, se comprueban las variables de entorno y se presenta el resultado.
 */
import { CliError, EXIT, type ProblemaResumen, type Resultado } from "../cli";
import type { Dependencias } from "../contexto";
import {
  cambiarHabilitacionHerramienta,
  descubrirHerramientas,
  registrarFuente,
} from "../../../packages/core/src/agents-admin/fuentes";
import { problemasConfigMcp, variablesFaltantes } from "../mcp-config";
import { ok, rutaDe, leerJson, type EntradaAccion } from "./comun";

export async function ejecutarHerramientas(accion: string, entrada: EntradaAccion, deps: Dependencias): Promise<Resultado> {
  switch (accion) {
    case "fuentes-listar":
      return fuentesListar(deps);
    case "fuente-mcp-registrar":
      return fuenteMcpRegistrar(entrada, deps);
    case "descubrir":
      return descubrir(entrada, deps);
    case "habilitar":
      return habilitacion(entrada, deps, true);
    case "deshabilitar":
      return habilitacion(entrada, deps, false);
    default:
      throw new CliError("USO", `Acción desconocida: ${accion}`, EXIT.USO);
  }
}

async function fuentesListar(deps: Dependencias): Promise<Resultado> {
  const fuentes = await deps.admin.tools.list(deps.organizationId);
  const objetos = fuentes.map((f) => ({
    tipo: "fuente",
    nombre: f.source.name,
    origen: f.source.kind,
    habilitada: f.source.enabled,
    herramientas: f.tools.length,
    herramientasHabilitadas: f.tools.filter((t) => t.enabled).length,
  }));
  const lineas = fuentes.map(
    (f) =>
      `${f.source.name}  ${f.source.kind}  ${f.source.enabled ? "activa" : "desactivada"}  herramientas: ${f.tools.length} (habilitadas: ${f.tools.filter((t) => t.enabled).length})`,
  );
  if (lineas.length === 0) lineas.push("No hay fuentes de herramientas. Registra una con: pnpm agentes herramientas fuente-mcp-registrar --archivo <ruta.json>");
  return ok(lineas, objetos);
}

async function fuenteMcpRegistrar(entrada: EntradaAccion, deps: Dependencias): Promise<Resultado> {
  const documento = await leerJson(deps, rutaDe(entrada));
  if (!documento || typeof documento !== "object" || Array.isArray(documento)) {
    throw new CliError("FUENTE_INVALIDA", "La fuente debe ser un objeto JSON", EXIT.VALIDACION);
  }
  const registro = documento as { name?: unknown; kind?: unknown; config?: unknown };
  if (registro.kind !== "mcp") {
    throw new CliError("FUENTE_INVALIDA", "fuente-mcp-registrar solo admite fuentes de tipo mcp (kind: \"mcp\")", EXIT.VALIDACION);
  }
  const problemas = problemasConfigMcp(registro.config);
  if (problemas.length > 0) {
    throw new CliError(
      "FUENTE_INVALIDA",
      "La configuración MCP no es válida",
      EXIT.VALIDACION,
      problemas.map((m): ProblemaResumen => ({ codigo: "FUENTE_INVALIDA", mensaje: m })),
    );
  }

  const guardada = await registrarFuente(deps.organizationId, documento, deps.admin);
  const faltantes = variablesFaltantes(registro.config, deps.entorno);
  const lineas = [
    `Fuente ${guardada.fuente} ${guardada.creada ? "registrada" : "actualizada"}. Herramientas guardadas: ${guardada.herramientas}.`,
    "Descúbrelas con: pnpm agentes herramientas descubrir " + guardada.fuente,
  ];
  if (faltantes.length > 0) lineas.push(`Variables de entorno necesarias para conectar (no se guardan): ${faltantes.join(", ")}.`);
  return ok(lineas, [
    {
      tipo: "fuente",
      nombre: guardada.fuente,
      origen: "mcp",
      creada: guardada.creada,
      herramientas: guardada.herramientas,
      variablesPendientes: faltantes,
    },
  ]);
}

async function descubrir(entrada: EntradaAccion, deps: Dependencias): Promise<Resultado> {
  const fuente = entrada.posicionales[0] as string;
  const existente = await deps.admin.tools.getSource(deps.organizationId, fuente);
  if (!existente) throw new CliError("FUENTE_NO_ENCONTRADA", `Fuente no encontrada: ${fuente}`, EXIT.NO_ENCONTRADO);
  if (existente.source.kind === "mcp") {
    const faltantes = variablesFaltantes(existente.source.config, deps.entorno);
    if (faltantes.length > 0) {
      throw new CliError(
        "VARIABLES_FALTANTES",
        `Faltan variables de entorno para conectar con ${fuente}: ${faltantes.join(", ")}`,
        EXIT.INFRAESTRUCTURA,
      );
    }
  }

  const resultado = await descubrirHerramientas(deps.organizationId, fuente, { tools: deps.admin.tools, discovery: deps.discovery });
  const objetos: Array<Record<string, unknown>> = resultado.herramientas.map((h) => ({
    tipo: "herramienta",
    fuente,
    id: h.id,
    soloLectura: h.readOnly,
    habilitada: h.habilitada,
  }));
  objetos.push(...resultado.rechazadas.map((r) => ({ tipo: "rechazada", fuente, nombre: r.nombre, motivo: r.motivo })));

  const lineas = resultado.herramientas.map(
    (h) => `${h.id}  solo lectura: ${h.readOnly ? "sí" : "no"}  habilitada: ${h.habilitada ? "sí" : "no"}`,
  );
  for (const r of resultado.rechazadas) lineas.push(`Rechazada ${r.nombre}: ${r.motivo}`);
  if (lineas.length === 0) lineas.push(`El servidor de ${fuente} no publica herramientas.`);
  return ok(lineas, objetos);
}

/** Id de herramienta de una fuente MCP: `mcp.<fuente>.<nombre>`. Devuelve la fuente o lanza de uso. */
function fuenteDeHerramienta(toolId: string): string {
  const partes = toolId.split(".");
  if (partes.length !== 3 || partes[0] !== "mcp" || !partes[1] || !partes[2]) {
    throw new CliError(
      "USO",
      "Solo se habilitan o deshabilitan herramientas de fuentes MCP, con forma mcp.<fuente>.<nombre>",
      EXIT.USO,
    );
  }
  return partes[1];
}

async function habilitacion(entrada: EntradaAccion, deps: Dependencias, habilitar: boolean): Promise<Resultado> {
  const toolId = entrada.posicionales[0] as string;
  const fuente = fuenteDeHerramienta(toolId);
  const resultado = await cambiarHabilitacionHerramienta(deps.organizationId, fuente, toolId, habilitar, deps.admin);
  const verbo = habilitar ? "habilitada" : "deshabilitada";
  return ok([`Herramienta ${resultado.herramienta} ${verbo}.`], [
    { tipo: "herramienta", fuente, id: resultado.herramienta, habilitada: resultado.habilitada },
  ]);
}
