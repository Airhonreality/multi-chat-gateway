import { evaluarHerramienta, type HerramientaDescubierta, type McpDiscoveryPort } from "@agency/core";
import { conectarServidorMcp, type ConexionMcp, type HerramientaDescubierta as HerramientaListadaMcp, type OpcionesConexion } from "./conexion";
import { McpClientError } from "./errores";

/**
 * Implementación de McpDiscoveryPort (core) sobre el cliente MCP. Se conecta al servidor de una
 * fuente, lista sus herramientas y cierra la conexión siempre, también en error.
 *
 * - El llamador resuelve la configuración antes (URL o comando de lista blanca, cabeceras con
 *   valores ya leídos de secretos). Este adaptador no lee secretos ni conoce referencias.
 * - Ningún error ni resultado contiene valores de la configuración: los errores de conexión llegan
 *   como McpClientError con mensaje fijo.
 * - El esquema se valida con evaluarHerramienta de core, la misma regla que usa el caso de uso. Si
 *   usa palabras clave fuera del subconjunto, la herramienta sale con motivo y `inputSchema: null`
 *   (sin esquema utilizable). Core la rechaza al guardar.
 */

/** Tiempo máximo para listar herramientas tras la conexión. */
export const TIEMPO_DESCUBRIMIENTO_POR_DEFECTO_MS = 30_000;

/** Segmento de servidor admitido en el id: letra inicial, minúsculas, dígitos y guion bajo. */
const SEGMENTO_SERVIDOR = /^[a-z][a-z0-9_]{0,31}$/;

/** Herramienta publicada por el servidor, con el motivo de rechazo cuando el esquema no es utilizable. */
export interface HerramientaDescubiertaMcp extends HerramientaDescubierta {
  /** Solo presente si la herramienta no es utilizable; en ese caso `inputSchema` es null. */
  motivoRechazo?: string;
}

export interface OpcionesDescubrimiento {
  /** Lista blanca de comandos stdio. Vacía o ausente = ningún comando stdio. */
  comandosPermitidos?: readonly string[];
  tiempoConexionMs?: number;
  tiempoMaximoMs?: number;
  /** Inyección para pruebas. Por defecto, conectarServidorMcp. */
  conectar?: (opciones: OpcionesConexion) => Promise<ConexionMcp>;
}

/** Ejecuta una operación con límite de tiempo. El temporizador se limpia siempre. */
async function conTiempoMaximo<T>(ms: number, operacion: () => Promise<T>): Promise<T> {
  let temporizador: ReturnType<typeof setTimeout> | undefined;
  const limite = new Promise<never>((_, rechazar) => {
    temporizador = setTimeout(() => rechazar(new McpClientError("TIEMPO_AGOTADO", "El servidor MCP no respondió a tiempo")), ms);
  });
  try {
    return await Promise.race([operacion(), limite]);
  } finally {
    clearTimeout(temporizador);
  }
}

/** Traduce las herramientas del servidor al formato del puerto, validando el esquema con core. */
function traducir(servidor: string, publicadas: HerramientaListadaMcp[]): HerramientaDescubiertaMcp[] {
  const vistas = new Set<string>();
  return publicadas.map((herramienta) => {
    const id = `mcp.${servidor}.${herramienta.nombre}`;
    const evaluacion = evaluarHerramienta({ id, inputSchema: herramienta.inputSchema, readOnly: herramienta.readOnly }, servidor, vistas);
    const base = {
      id,
      ...(herramienta.descripcion !== undefined ? { descripcion: herramienta.descripcion } : {}),
      readOnly: herramienta.readOnly,
    };
    if (!evaluacion.ok) return { ...base, inputSchema: null, motivoRechazo: evaluacion.motivo };
    vistas.add(id);
    return { ...base, inputSchema: evaluacion.schema };
  });
}

/**
 * Crea el adaptador de descubrimiento. `descubrir` lanza McpClientError si no puede conectar o
 * listar; en ese caso no devuelve nada y la conexión, si llegó a abrirse, queda cerrada.
 */
export function createMcpDiscovery(opciones: OpcionesDescubrimiento = {}): McpDiscoveryPort {
  const conectar = opciones.conectar ?? conectarServidorMcp;
  const tiempoMaximoMs = opciones.tiempoMaximoMs ?? TIEMPO_DESCUBRIMIENTO_POR_DEFECTO_MS;

  return {
    async descubrir(fuente): Promise<HerramientaDescubiertaMcp[]> {
      if (fuente.kind !== "mcp") {
        throw new McpClientError("CONFIG_INVALIDA", "El descubrimiento solo admite fuentes de tipo mcp");
      }
      if (!SEGMENTO_SERVIDOR.test(fuente.name)) {
        throw new McpClientError("CONFIG_INVALIDA", "El nombre de la fuente no es válido para un id de herramienta");
      }

      // Si conectar lanza, no hay conexión que cerrar: el error ya es tipado y sin datos de configuración.
      const conexion = await conectar({
        config: fuente.config,
        ...(opciones.comandosPermitidos !== undefined ? { comandosPermitidos: opciones.comandosPermitidos } : {}),
        ...(opciones.tiempoConexionMs !== undefined ? { tiempoConexionMs: opciones.tiempoConexionMs } : {}),
      });

      try {
        const publicadas = await conTiempoMaximo(tiempoMaximoMs, () => conexion.listTools());
        return traducir(fuente.name, publicadas);
      } finally {
        // Cierre siempre, también en error. Un fallo al cerrar no debe ocultar el resultado ni el error original.
        await conexion.close().catch(() => undefined);
      }
    },
  };
}
