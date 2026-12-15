import type { ToolSourceRepositoryPort } from "./ports";
import { AgentesAdminError, lanzarProblemas } from "./errors";
import {
  CAMPO_CONEXION_BD,
  ConfigBaseDatos,
  FuenteBdEntrada,
  problemasDeConfiguracion,
  problemasDeSoloLectura,
  type BaseDatosPort,
  type InspeccionBd,
} from "./base-datos";
import type { FuenteGuardada } from "./fuentes";

/*
 * Registro de una fuente de base de datos. Es el único camino para crear una fuente `base_datos`:
 * `registrarFuente` (genérico) la rechaza, porque aquí es donde se verifica que la conexión sea de
 * solo lectura y que la lista blanca coincida con la base real.
 */

/**
 * Registra o actualiza una fuente de base de datos. Antes de guardar consulta la base con el
 * secreto: si el usuario puede escribir (o es superusuario, o salta RLS), no se registra nada.
 * Tampoco se registra si la lista blanca no coincide con las tablas, columnas o indicador de
 * organización reales. Las herramientas se borran: `descubrir` las regenera desde la configuración.
 */
export async function registrarFuenteBaseDatos(
  organizationId: string,
  entrada: unknown,
  deps: { tools: ToolSourceRepositoryPort; bd: BaseDatosPort },
): Promise<FuenteGuardada> {
  const resultado = FuenteBdEntrada.safeParse(entrada);
  if (!resultado.success) {
    const primero = resultado.error.issues[0];
    throw new AgentesAdminError("FUENTE_INVALIDA", `Fuente no válida: ${primero?.path.map(String).join(".") ?? ""} ${primero?.message ?? ""}`.trim());
  }
  const { name, secreto, enabled, kind: _tipo, ...resto } = resultado.data;
  const config = ConfigBaseDatos.parse(resto);

  const existentes = await deps.tools.list(organizationId);
  const otra = existentes.find((f) => f.source.kind === "base_datos" && f.source.name !== name);
  if (otra) {
    throw new AgentesAdminError(
      "FUENTE_INVALIDA",
      `Ya hay una fuente base_datos en la organización (${otra.source.name}). Las herramientas se llaman base_datos.<tabla>.buscar: solo puede haber una.`,
    );
  }
  const previa = existentes.find((f) => f.source.name === name);
  if (previa && previa.source.kind !== "base_datos") {
    throw new AgentesAdminError("FUENTE_INVALIDA", `Ya existe la fuente ${name} de tipo ${previa.source.kind}`);
  }

  let inspeccion: InspeccionBd;
  try {
    inspeccion = await deps.bd.inspeccionar({
      organizationId,
      secreto,
      esquema: config.esquema,
      tablas: config.tablas.map((t) => t.nombre),
    });
  } catch {
    // El error original puede traer datos de conexión: no se reenvía.
    throw new AgentesAdminError("FUENTE_BD_NO_VERIFICADA", `No se pudo verificar la conexión de la fuente ${name}`);
  }

  lanzarProblemas(problemasDeSoloLectura(inspeccion));
  lanzarProblemas(problemasDeConfiguracion(config, inspeccion));

  const guardada = await deps.tools.saveSource(organizationId, {
    name,
    kind: "base_datos",
    config,
    secretRefs: [{ campo: CAMPO_CONEXION_BD, secreto }],
    enabled: enabled ?? previa?.source.enabled ?? true,
    tools: [],
  });
  return { fuente: name, creada: !previa, herramientas: guardada.tools.length };
}
