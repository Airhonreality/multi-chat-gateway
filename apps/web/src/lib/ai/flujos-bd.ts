import {
  AgentesAdminError,
  CAMPO_CONEXION_BD,
  ConfigBaseDatos,
  type ContextoTurnoFlujo,
  type HerramientaOmitida,
  type SecretsPort,
  type ToolProvider,
} from "@agency/core";
import { abrirProveedorBaseDatos } from "@agency/db";

/*
 * Herramientas base_datos de un turno de flujo (E14, secciones 5 y 6). Por turno se abre una conexión de
 * solo lectura a la base de la fuente, se verifica de nuevo (los permisos pueden haber cambiado desde el
 * registro) y se exponen solo las herramientas `base_datos.<tabla>.buscar` que el operador habilitó y
 * que la base sigue admitiendo. El servidor fija la organización: el modelo nunca la envía.
 *
 * Igual que las fuentes MCP: si el secreto de conexión falta o la base no pasa la verificación, la fuente
 * se omite con un motivo seguro (sin cadenas de conexión ni valores) y el turno continúa.
 */

export interface FuenteBdTurno {
  nombre: string;
  /** Configuración guardada: lista blanca de tablas, esquema y límites. Sin cadena de conexión. */
  config: Record<string, unknown>;
  /** Referencias a secretos de la fuente. La de `conexion` apunta al secreto con la cadena de conexión. */
  secretRefs: Array<{ campo: string; secreto: string }>;
  /** Ids `base_datos.<tabla>.buscar` habilitados por el operador. */
  habilitadas: Array<{ id: string; readOnly: boolean }>;
}

export type FuenteBdAbierta =
  | {
      kind: "abierta";
      proveedor: ToolProvider<ContextoTurnoFlujo, unknown>;
      omitidas: HerramientaOmitida[];
      liberar: () => Promise<void>;
    }
  | { kind: "omitida"; motivo: string; omitidas: HerramientaOmitida[] };

/** Apertura de la conexión de una fuente base_datos. */
export type FuenteBdAbrir = typeof abrirProveedorBaseDatos;

export interface OpcionesFuenteBd {
  /** Organización del turno, fijada por el servidor. */
  organizationId: string;
  secretos: SecretsPort;
  /** Apertura del proveedor. Por defecto, el driver de packages/db; inyectable en pruebas. */
  abrir?: FuenteBdAbrir;
}

const omitida = (motivo: string): FuenteBdAbierta => ({ kind: "omitida", motivo, omitidas: [] });

/** Motivo seguro de un fallo al abrir: los errores de la capa de agentes son mensajes sin datos de conexión. */
function motivoDeApertura(error: unknown): string {
  if (error instanceof AgentesAdminError) return `La base no pasa la verificación de solo lectura: ${error.message}`;
  return "No se pudo abrir la conexión de solo lectura de la base";
}

export async function abrirFuenteBdParaTurno(fuente: FuenteBdTurno, opciones: OpcionesFuenteBd): Promise<FuenteBdAbierta> {
  const referencia = fuente.secretRefs.find((r) => r.campo === CAMPO_CONEXION_BD);
  if (!referencia) return omitida("La fuente no tiene secreto de conexión registrado");

  const config = ConfigBaseDatos.safeParse(fuente.config);
  if (!config.success) return omitida("La configuración de la fuente no es válida: vuelve a registrarla");

  // Comprobación explícita: un secreto ausente se nombra como motivo; el valor nunca sale de aquí.
  try {
    await opciones.secretos.get({ organizationId: opciones.organizationId, name: referencia.secreto });
  } catch {
    return omitida(`No está disponible el secreto de conexión ${referencia.secreto}`);
  }

  const abrir = opciones.abrir ?? abrirProveedorBaseDatos;
  let abierta: Awaited<ReturnType<FuenteBdAbrir>>;
  try {
    abierta = await abrir({
      organizationId: opciones.organizationId,
      secreto: referencia.secreto,
      config: config.data,
      secretos: opciones.secretos,
    });
  } catch (error) {
    return omitida(motivoDeApertura(error));
  }

  const disponibles = new Set(abierta.proveedor.list().map((d) => d.id));
  const omitidas: HerramientaOmitida[] = [];
  const soloLectura = new Set<string>();
  for (const h of fuente.habilitadas) {
    if (!h.readOnly) omitidas.push({ origen: h.id, motivo: "herramienta de escritura: no se expone a agentes de cliente" });
    else if (!disponibles.has(h.id)) {
      omitidas.push({ origen: h.id, motivo: "la base ya no admite esta tabla: vuelve a descubrir la fuente" });
    } else soloLectura.add(h.id);
  }
  if (soloLectura.size === 0) {
    await abierta.cerrar().catch(() => undefined);
    return { kind: "omitida", motivo: "No hay herramientas de solo lectura disponibles", omitidas };
  }

  const proveedor: ToolProvider<ContextoTurnoFlujo, unknown> = {
    origen: "base_datos",
    list: () => abierta.proveedor.list().filter((d) => soloLectura.has(d.id)),
    call: async (id, args) => {
      if (!soloLectura.has(id)) return { ok: false, code: "UNKNOWN_TOOL", message: "Herramienta no registrada" };
      // La organización sale de la opción del servidor, nunca de los argumentos del modelo.
      return abierta.proveedor.call(id, args, { organizationId: opciones.organizationId });
    },
  };
  return {
    kind: "abierta",
    proveedor,
    omitidas,
    liberar: async () => {
      await abierta.cerrar().catch(() => undefined);
    },
  };
}
