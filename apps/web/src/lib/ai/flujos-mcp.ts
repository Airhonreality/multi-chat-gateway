import type { ContextoTurnoFlujo, HerramientaOmitida, ToolProvider } from "@agency/core";
/*
 * El paquete mcp-client no es dependencia de apps/web (cambiarlo tocaría pnpm-lock.yaml). Se importa
 * por ruta relativa, igual que hace la CLI `pnpm agentes`. Las pruebas de la app no lo cargan.
 */
import {
  comandosPermitidosDesde,
  conectarServidorMcp,
  crearProveedorHerramientasMcp,
  resolverConfigMcp,
  variablesFaltantes,
} from "../../../../../packages/mcp-client/src/index";

/*
 * Fuentes MCP para un turno de flujo (E14, sección 5). Por turno se conecta a cada fuente habilitada,
 * se listan sus herramientas y se conservan solo las habilitadas, de solo lectura y publicadas por el
 * servidor. Las credenciales llegan del entorno del proceso: si faltan, la fuente se omite con motivo
 * (nombres de variable, nunca valores) y el turno continúa.
 */

export interface FuenteMcpTurno {
  nombre: string;
  /** Configuración guardada (referencias al entorno, sin valores). */
  config: Record<string, unknown>;
  /** Ids `mcp.<fuente>.<nombre>` habilitados por el operador. Solo se usan los de solo lectura. */
  habilitadas: Array<{ id: string; readOnly: boolean }>;
}

export type FuenteMcpAbierta =
  | {
      kind: "abierta";
      proveedor: ToolProvider<ContextoTurnoFlujo, unknown>;
      omitidas: HerramientaOmitida[];
      liberar: () => Promise<void>;
    }
  | { kind: "omitida"; motivo: string };

export interface OpcionesFuenteMcp {
  entorno: Readonly<Record<string, string | undefined>>;
}

export async function abrirFuenteMcpParaTurno(fuente: FuenteMcpTurno, opciones: OpcionesFuenteMcp): Promise<FuenteMcpAbierta> {
  const faltan = variablesFaltantes(fuente.config, opciones.entorno);
  if (faltan.length > 0) return { kind: "omitida", motivo: `Faltan variables de entorno: ${faltan.join(", ")}` };

  let config: Record<string, unknown>;
  try {
    config = resolverConfigMcp(fuente.config, opciones.entorno);
  } catch {
    return { kind: "omitida", motivo: "La configuración del servidor MCP no se puede resolver" };
  }

  const omitidas: HerramientaOmitida[] = [];
  const soloLectura = new Set<string>();
  for (const h of fuente.habilitadas) {
    if (h.readOnly) soloLectura.add(h.id);
    else omitidas.push({ origen: h.id, motivo: "herramienta de escritura: no se expone a agentes de cliente" });
  }
  if (soloLectura.size === 0) return { kind: "omitida", motivo: "No hay herramientas de solo lectura habilitadas" };

  let conexion: Awaited<ReturnType<typeof conectarServidorMcp>>;
  try {
    conexion = await conectarServidorMcp({ config, comandosPermitidos: comandosPermitidosDesde(opciones.entorno) });
  } catch {
    return { kind: "omitida", motivo: "No se pudo conectar al servidor MCP" };
  }

  let publicadas: Awaited<ReturnType<typeof crearProveedorHerramientasMcp>>;
  try {
    publicadas = await crearProveedorHerramientasMcp({ conexion });
  } catch {
    await conexion.close().catch(() => undefined);
    return { kind: "omitida", motivo: "No se pudieron listar las herramientas del servidor MCP" };
  }

  const disponibles = new Set(publicadas.list().filter((d) => d.readOnly && d.disponibleParaAgentesCliente).map((d) => d.id));
  for (const id of soloLectura) {
    if (!disponibles.has(id)) omitidas.push({ origen: id, motivo: "el servidor no publica esta herramienta de solo lectura" });
  }

  const proveedor: ToolProvider<ContextoTurnoFlujo, unknown> = {
    origen: "mcp",
    list: () => publicadas.list().filter((d) => soloLectura.has(d.id) && d.readOnly && d.disponibleParaAgentesCliente),
    call: (id, args, ctx) => publicadas.call(id, args, ctx),
  };
  return {
    kind: "abierta",
    proveedor,
    omitidas,
    liberar: async () => {
      await conexion.close().catch(() => undefined);
    },
  };
}
