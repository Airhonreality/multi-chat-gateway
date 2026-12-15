/*
 * Comando `aplicar <documento.json> [--ejecutar]`. Por defecto muestra el plan y no escribe nada.
 * Con --ejecutar aplica solo si el plan no tiene errores. Un documento aplicado dos veces no crea
 * versiones nuevas: el caso de uso compara por hash de contenido.
 */
import { CliError, EXIT, type ProblemaResumen, type Resultado } from "../cli";
import type { Dependencias } from "../contexto";
import {
  aplicarConfiguracion,
  planificarConfiguracion,
  type AccionPlan,
  type PlanConfiguracion,
} from "../../../packages/core/src/agents-admin/configuracion";
import { problemasConfigMcp } from "../mcp-config";
import { leerJson, type EntradaAccion } from "./comun";

const VERBO: Record<AccionPlan["accion"], string> = {
  crear: "crear",
  nueva_version: "nueva versión de",
  actualizar: "actualizar",
  sin_cambios: "sin cambios en",
  error: "ERROR en",
};

export async function ejecutarAplicar(_accion: string, entrada: EntradaAccion, deps: Dependencias): Promise<Resultado> {
  const ruta = entrada.posicionales[0] as string;
  const ejecutar = entrada.opciones.ejecutar === true;
  const documento = await leerJson(deps, ruta);

  // Las fuentes MCP con valores literales se rechazan aquí: el caso de uso no conoce esa regla.
  const problemasMcp = fuentesMcpInvalidas(documento);
  if (problemasMcp.length > 0) {
    throw new CliError("CONFIGURACION_CON_ERRORES", "El documento tiene fuentes MCP no válidas. No se ha aplicado nada.", EXIT.VALIDACION, problemasMcp);
  }

  const opciones = { createdByMembershipId: deps.membershipId };
  const plan = ejecutar
    ? await planYAplicar(documento, deps, opciones)
    : await planificarConfiguracion(deps.organizationId, documento, deps.admin);

  return presentar(plan, ejecutar);
}

/** Si el plan no tiene errores, aplica; si los tiene, devuelve el plan sin escribir nada. */
async function planYAplicar(
  documento: unknown,
  deps: Dependencias,
  opciones: { createdByMembershipId: string | null },
): Promise<PlanConfiguracion> {
  const previo = await planificarConfiguracion(deps.organizationId, documento, deps.admin);
  if (previo.tieneErrores) return { ...previo, modo: "aplicar", ejecutado: false };
  return aplicarConfiguracion(deps.organizationId, documento, deps.admin, { modo: "aplicar", ...opciones });
}

function presentar(plan: PlanConfiguracion, ejecutar: boolean): Resultado {
  const objetos: Array<Record<string, unknown>> = plan.acciones.map((a) => ({
    tipo: a.tipo,
    id: a.id,
    accion: a.accion,
    version: a.version,
    problemas: a.problemas.map((p) => ({ codigo: p.codigo, mensaje: p.mensaje })),
  }));
  objetos.push({
    tipo: "resumen",
    modo: ejecutar ? "aplicar" : "dry-run",
    tieneErrores: plan.tieneErrores,
    ejecutado: plan.ejecutado,
  });

  const lineas: string[] = [];
  for (const a of plan.acciones) {
    const version = a.version !== null && a.accion !== "error" ? ` v${a.version}` : "";
    lineas.push(`${VERBO[a.accion]} ${a.tipo} ${a.id}${version}`);
    for (const p of a.problemas) lineas.push(`    ${p.codigo}: ${p.mensaje}`);
  }
  if (plan.acciones.length === 0) lineas.push("El documento no tiene elementos.");

  if (plan.tieneErrores) {
    lineas.push("", "El plan tiene errores. No se ha aplicado nada.");
    return { salida: EXIT.VALIDACION, lineas, objetos };
  }
  lineas.push("");
  lineas.push(
    ejecutar
      ? "Documento aplicado."
      : "Plan (dry-run): no se ha escrito nada. Usa --ejecutar para aplicarlo.",
  );
  return { salida: EXIT.OK, lineas, objetos };
}

/** Problemas de las fuentes MCP del documento (solo las de kind mcp). Sin valores en los mensajes. */
function fuentesMcpInvalidas(documento: unknown): ProblemaResumen[] {
  if (!documento || typeof documento !== "object") return [];
  const fuentes = (documento as { fuentes?: unknown }).fuentes;
  if (!Array.isArray(fuentes)) return [];
  const problemas: ProblemaResumen[] = [];
  for (const fuente of fuentes) {
    if (!fuente || typeof fuente !== "object") continue;
    const registro = fuente as { name?: unknown; kind?: unknown; config?: unknown };
    if (registro.kind !== "mcp") continue;
    const nombre = typeof registro.name === "string" ? registro.name : "(sin nombre)";
    for (const mensaje of problemasConfigMcp(registro.config)) {
      problemas.push({ codigo: "FUENTE_INVALIDA", mensaje: `fuente ${nombre}: ${mensaje}` });
    }
  }
  return problemas;
}
