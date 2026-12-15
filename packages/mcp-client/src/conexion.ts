import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { parseConfigServidorMcp, type ConfigServidorMcp } from "./config";
import { McpClientError } from "./errores";
import {
  envolverResultado,
  LIMITE_BYTES_POR_DEFECTO,
  type ContenidoCrudoMcp,
  type ResultadoHerramientaMcp,
} from "./resultado";

/** Tiempos por defecto. Los flujos pueden sobrescribirlos por llamada. */
export const TIEMPO_CONEXION_POR_DEFECTO_MS = 15_000;
export const TIEMPO_LLAMADA_POR_DEFECTO_MS = 10_000;
/** Páginas máximas de tools/list para evitar bucles con un servidor defectuoso. */
const MAX_PAGINAS_LISTADO = 50;

export interface HerramientaDescubierta {
  nombre: string;
  descripcion?: string;
  /** JSON Schema tal cual lo publica el servidor. */
  inputSchema: Record<string, unknown>;
  /** true solo si el servidor declara annotations.readOnlyHint === true. Por defecto se trata como escritura. */
  readOnly: boolean;
}

export interface OpcionesLlamada {
  tiempoMaxMs?: number;
  limiteBytes?: number;
}

export interface OpcionesConexion {
  /** Configuración sin validar; se valida dentro de conectarServidorMcp. */
  config: unknown;
  /** Lista blanca de comandos stdio permitidos. Vacía o ausente = ningún comando stdio. */
  comandosPermitidos?: readonly string[];
  tiempoConexionMs?: number;
}

export interface ConexionMcp {
  readonly nombre: string;
  listTools(): Promise<HerramientaDescubierta[]>;
  callTool(nombre: string, argumentos: Record<string, unknown>, opciones?: OpcionesLlamada): Promise<ResultadoHerramientaMcp>;
  close(): Promise<void>;
}

/** Traduce un error del SDK a un código propio sin copiar su mensaje (puede contener texto del servidor). */
function mapearError(error: unknown, fase: "llamada" | "transporte"): McpClientError {
  if (error instanceof McpClientError) return error;
  if (error instanceof McpError) {
    if (error.code === ErrorCode.RequestTimeout) return new McpClientError("TIEMPO_AGOTADO", "El servidor MCP no respondió a tiempo");
    if (error.code === ErrorCode.InvalidParams) return new McpClientError("ARGUMENTOS_INVALIDOS", "El servidor MCP rechazó los argumentos de la herramienta");
    return new McpClientError("ERROR_PROTOCOLO", "El servidor MCP devolvió un error de protocolo");
  }
  if (error instanceof StreamableHTTPError) {
    return new McpClientError("CONEXION_FALLIDA", `Fallo HTTP al hablar con el servidor MCP (estado ${error.code ?? "desconocido"})`);
  }
  return fase === "transporte"
    ? new McpClientError("CONEXION_FALLIDA", "No se pudo establecer la conexión con el servidor MCP")
    : new McpClientError("ERROR_TRANSPORTE", "Fallo de transporte al llamar a la herramienta MCP");
}

/** Ejecuta una promesa con límite de tiempo; al vencer aborta la operación y limpia el temporizador. */
async function conTiempoMaximo<T>(
  ms: number,
  operacion: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controlador = new AbortController();
  let temporizador: ReturnType<typeof setTimeout> | undefined;
  const limite = new Promise<never>((_, rechazar) => {
    temporizador = setTimeout(() => {
      controlador.abort();
      rechazar(new McpClientError("TIEMPO_AGOTADO", "El servidor MCP no respondió a tiempo"));
    }, ms);
  });
  try {
    return await Promise.race([operacion(controlador.signal), limite]);
  } finally {
    clearTimeout(temporizador);
  }
}

function crearTransporte(config: ConfigServidorMcp): Transport {
  if (config.transporte === "http") {
    return new StreamableHTTPClientTransport(new URL(config.url), {
      requestInit: { headers: { ...config.cabeceras } },
    });
  }
  // Sin shell: spawn recibe el ejecutable y argumentos literales. stderr se descarta para no filtrar secretos a logs.
  return new StdioClientTransport({
    command: config.comando,
    args: config.argumentos,
    env: { ...getDefaultEnvironment(), ...config.entorno },
    stderr: "ignore",
  });
}

/**
 * Conecta con un servidor MCP por HTTP (streamable) o stdio. Valida la configuración, aplica la
 * lista blanca de comandos antes de lanzar ningún proceso y devuelve una conexión cerrable.
 */
export async function conectarServidorMcp(opciones: OpcionesConexion): Promise<ConexionMcp> {
  const config = parseConfigServidorMcp(opciones.config);

  if (config.transporte === "stdio") {
    const permitidos = opciones.comandosPermitidos ?? [];
    if (!permitidos.includes(config.comando)) {
      throw new McpClientError("COMANDO_NO_PERMITIDO", "El comando stdio no está en la lista blanca de este entorno");
    }
  }

  const transporte = crearTransporte(config);
  const cliente = new Client({ name: "agency-mcp-client", version: "0.1.0" });
  const tiempoConexion = opciones.tiempoConexionMs ?? TIEMPO_CONEXION_POR_DEFECTO_MS;

  try {
    await conTiempoMaximo(tiempoConexion, (signal) => cliente.connect(transporte, { signal, timeout: tiempoConexion }));
  } catch (error) {
    await transporte.close().catch(() => undefined);
    if (error instanceof McpClientError) throw error;
    throw mapearError(error, "transporte");
  }

  return crearConexion(config.nombre, cliente);
}

function crearConexion(nombre: string, cliente: Client): ConexionMcp {
  let cerrada = false;

  const asegurarAbierta = (): void => {
    if (cerrada) throw new McpClientError("DESCONECTADO", "La conexión con el servidor MCP está cerrada");
  };

  return {
    nombre,

    async listTools(): Promise<HerramientaDescubierta[]> {
      asegurarAbierta();
      const herramientas: HerramientaDescubierta[] = [];
      let cursor: string | undefined;
      try {
        for (let pagina = 0; pagina < MAX_PAGINAS_LISTADO; pagina++) {
          const respuesta = await cliente.listTools(cursor ? { cursor } : undefined);
          for (const herramienta of respuesta.tools) {
            herramientas.push({
              nombre: herramienta.name,
              ...(herramienta.description !== undefined ? { descripcion: herramienta.description } : {}),
              inputSchema: herramienta.inputSchema as Record<string, unknown>,
              readOnly: herramienta.annotations?.readOnlyHint === true,
            });
          }
          cursor = respuesta.nextCursor;
          if (!cursor) return herramientas;
        }
        throw new McpClientError("ERROR_PROTOCOLO", "El servidor MCP devolvió demasiadas páginas de herramientas");
      } catch (error) {
        throw mapearError(error, "llamada");
      }
    },

    async callTool(herramienta, argumentos, opciones = {}): Promise<ResultadoHerramientaMcp> {
      asegurarAbierta();
      const tiempoMax = opciones.tiempoMaxMs ?? TIEMPO_LLAMADA_POR_DEFECTO_MS;
      const limiteBytes = opciones.limiteBytes ?? LIMITE_BYTES_POR_DEFECTO;
      try {
        const respuesta = await conTiempoMaximo(tiempoMax, (signal) =>
          cliente.callTool({ name: herramienta, arguments: argumentos }, undefined, { signal, timeout: tiempoMax }),
        );
        return envolverResultado(
          nombre,
          herramienta,
          (respuesta.content ?? []) as ContenidoCrudoMcp[],
          respuesta.isError === true,
          limiteBytes,
        );
      } catch (error) {
        throw mapearError(error, "llamada");
      }
    },

    async close(): Promise<void> {
      if (cerrada) return;
      cerrada = true;
      // Client.close() cierra el transporte; en stdio termina el proceso hijo.
      await cliente.close();
    },
  };
}
