import { JsonSchemaNode, ToolDefinition, ToolId } from "@agency/contracts";
import { validateAgainstSchema, type RegistryOutcome, type ToolProvider } from "@agency/core";
import type { ConexionMcp, HerramientaDescubierta } from "./conexion";
import { TIEMPO_LLAMADA_POR_DEFECTO_MS } from "./conexion";
import { McpClientError } from "./errores";
import { LIMITE_BYTES_POR_DEFECTO, truncarTexto, type BloqueResultadoMcp, type ResultadoHerramientaMcp } from "./resultado";

/**
 * Adaptador de un servidor MCP al registro de herramientas de core (ToolProvider).
 *
 * Decisiones de seguridad (ver docs/decisions/e14-agentes-mcp.md, secciones 5 y 6):
 * - Id estable `mcp.<servidor>.<nombre>`. Herramientas con nombres o servidores que no caben en
 *   el formato del registro se rechazan al descubrirlas, con motivo, sin lanzar.
 * - Solo `readOnly === true` (anotación del servidor) se marca como disponible para agentes de
 *   cliente. Las demás quedan registradas, pero el ejecutor debe filtrarlas, y `call` las rechaza
 *   si el contexto indica un agente de cliente.
 * - `organizationId` nunca viene del modelo: si el servidor lo declara, se quita del esquema visible
 *   y se inyecta desde el contexto del servidor. Si el servidor no lo declara, no se envía nunca.
 * - El esquema se valida con el validador de subconjunto de core. Las palabras clave de validación
 *   fuera de ese subconjunto (pattern, anyOf, $ref, format...) rechazan la herramienta: si el
 *   adaptador las ignorara, aceptaría argumentos que el servidor exige rechazar.
 * - Resultados: datos no confiables, con tiempo máximo y tope de bytes del serializado final.
 */

/** Contexto de cada llamada. Lo fija el servidor, nunca el modelo. */
export interface ContextoHerramientaMcp {
  /** Organización a la que pertenece la ejecución. Solo se usa si el servidor declara `organizationId`. */
  organizationId: string;
  /** true cuando el agente que llama habla con clientes: solo puede usar herramientas de solo lectura. */
  agenteDeCliente: boolean;
}

/** Definición tal como la publica el adaptador: la marca de disponibilidad va en el tipo. */
export type HerramientaMcpListada = ToolDefinition & {
  /** false cuando el servidor no marca la herramienta como solo lectura. */
  readonly disponibleParaAgentesCliente: boolean;
};

export interface RechazoHerramientaMcp {
  nombre: string;
  motivo: string;
}

export interface ProveedorHerramientasMcp extends ToolProvider<ContextoHerramientaMcp, ResultadoHerramientaMcp> {
  readonly origen: "mcp";
  readonly servidor: string;
  /** Herramientas que el servidor publicó y no se registraron, con motivo legible. */
  readonly rechazadas: ReadonlyArray<RechazoHerramientaMcp>;
  list(): HerramientaMcpListada[];
  disponibleParaAgentesCliente(id: string): boolean;
}

export interface OpcionesProveedorMcp {
  /** Conexión ya abierta. Su nombre es el segmento `<servidor>` del id. */
  conexion: ConexionMcp;
  /** Tiempo máximo por llamada. Debe estar entre 100 y 30000 ms (límites del contrato). */
  timeoutMs?: number;
  /** Tope de bytes del resultado serializado. Entre 256 y 1000000 (límites del contrato). */
  maxResultBytes?: number;
}

/** Segmento de servidor admitido en el id: letra inicial, minúsculas, dígitos y guion bajo. */
const SEGMENTO_SERVIDOR = /^[a-z][a-z0-9_]{0,31}$/;
const MAX_DESCRIPCION = 300;

/** Anotaciones de JSON Schema sin efecto en la validación: se descartan (el contrato no las admite). */
const ANOTACIONES_IGNORADAS = new Set([
  "$schema",
  "$id",
  "$comment",
  "title",
  "description",
  "examples",
  "default",
  "deprecated",
  "readOnly",
  "writeOnly",
]);
/** Palabras clave que el validador de core implementa. Cualquier otra rechaza la herramienta. */
const PALABRAS_SOPORTADAS = new Set([
  "type",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "enum",
  "minLength",
  "maxLength",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "minItems",
  "maxItems",
]);

type Normalizado<T> = { ok: true; value: T } | { ok: false; motivo: string };

function esObjeto(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === "object" && valor !== null && !Array.isArray(valor);
}

/** Quita anotaciones y rechaza palabras clave fuera del subconjunto, recursivamente. */
function normalizarNodo(nodo: unknown, ruta: string): Normalizado<Record<string, unknown>> {
  if (!esObjeto(nodo)) return { ok: false, motivo: `el esquema en ${ruta} no es un objeto` };
  const salida: Record<string, unknown> = {};
  for (const [clave, valor] of Object.entries(nodo)) {
    if (ANOTACIONES_IGNORADAS.has(clave)) continue;
    if (!PALABRAS_SOPORTADAS.has(clave)) {
      return { ok: false, motivo: `palabra clave de JSON Schema no soportada "${clave}" en ${ruta}` };
    }
    if (clave === "properties") {
      if (!esObjeto(valor)) return { ok: false, motivo: `"properties" no es un objeto en ${ruta}` };
      const props: Record<string, unknown> = {};
      for (const [nombre, hijo] of Object.entries(valor)) {
        const r = normalizarNodo(hijo, `${ruta}.${nombre}`);
        if (!r.ok) return r;
        props[nombre] = r.value;
      }
      salida.properties = props;
    } else if (clave === "items") {
      const r = normalizarNodo(valor, `${ruta}[]`);
      if (!r.ok) return r;
      salida.items = r.value;
    } else {
      salida[clave] = valor;
    }
  }
  return { ok: true, value: salida };
}

/**
 * Convierte el esquema publicado por el servidor en el subconjunto del contrato. Devuelve el
 * esquema visible para el modelo (sin organizationId) y si el servidor declara organizationId.
 */
function prepararEsquema(
  crudo: Record<string, unknown>,
): Normalizado<{ esquema: JsonSchemaNode; declaraOrganizacion: boolean }> {
  if (crudo.type !== "object") return { ok: false, motivo: "la raíz del esquema debe ser de tipo object" };
  const normal = normalizarNodo(crudo, "(raíz)");
  if (!normal.ok) return normal;

  const parsed = JsonSchemaNode.safeParse(normal.value);
  if (!parsed.success) {
    const ruta = parsed.error.issues[0]?.path.join(".") || "(raíz)";
    return { ok: false, motivo: `esquema no admitido por el registro en ${ruta}` };
  }

  const esquema = parsed.data;
  const props = esquema.properties ?? {};
  const declaraOrganizacion = Object.prototype.hasOwnProperty.call(props, "organizationId");
  if (!declaraOrganizacion) return { ok: true, value: { esquema, declaraOrganizacion } };

  const { organizationId: _quitada, ...visibles } = props;
  const sinOrganizacion: JsonSchemaNode = {
    ...esquema,
    properties: visibles,
    ...(esquema.required ? { required: esquema.required.filter((c) => c !== "organizationId") } : {}),
  };
  return { ok: true, value: { esquema: sinOrganizacion, declaraOrganizacion } };
}

const codificador = new TextEncoder();
const tamanoJson = (valor: unknown): number => codificador.encode(JSON.stringify(valor)).byteLength;

/** Recorta los bloques de texto a un presupuesto total y marca el resultado como truncado. */
function recortarTextos(resultado: ResultadoHerramientaMcp, presupuesto: number): ResultadoHerramientaMcp {
  let restante = Math.max(0, presupuesto);
  const contenido: BloqueResultadoMcp[] = [];
  for (const bloque of resultado.contenido) {
    if (bloque.tipo !== "texto") {
      contenido.push(bloque);
      continue;
    }
    const parcial = truncarTexto(bloque.texto, restante);
    restante -= codificador.encode(parcial.texto).byteLength;
    if (parcial.texto !== "") contenido.push({ tipo: "texto", texto: parcial.texto });
  }
  contenido.push({ tipo: "texto", texto: "[TRUNCADO: el resultado superó el tope de bytes de la herramienta]" });
  return { ...resultado, truncado: true, contenido };
}

/**
 * Garantiza que el serializado final cabe en `tope`. El límite de la conexión se aplica al texto,
 * pero el JSON escapa comillas y caracteres de control. Si no cabe, se recorta de nuevo el texto
 * (sin repetir la llamada al servidor, que podría tener efectos). Devuelve null si no se consigue.
 */
function ajustarAlTope(resultado: ResultadoHerramientaMcp, tope: number): ResultadoHerramientaMcp | null {
  if (tamanoJson(resultado) <= tope) return resultado;
  const textoBytes = resultado.contenido.reduce(
    (suma, b) => suma + (b.tipo === "texto" ? codificador.encode(b.texto).byteLength : 0),
    0,
  );
  let presupuesto = Math.floor((textoBytes * tope) / tamanoJson(resultado));
  for (let intento = 0; intento < 10 && presupuesto > 0; intento++) {
    const recortado = recortarTextos(resultado, presupuesto);
    if (tamanoJson(recortado) <= tope) return recortado;
    presupuesto = Math.floor(presupuesto * 0.8);
  }
  return null;
}

interface EntradaHerramienta {
  definicion: HerramientaMcpListada;
  nombreMcp: string;
  declaraOrganizacion: boolean;
}

/**
 * Descubre las herramientas del servidor y devuelve el proveedor para el registro. El descubrimiento
 * ocurre aquí (una vez) porque `ToolProvider.list` es síncrono.
 */
export async function crearProveedorHerramientasMcp(opciones: OpcionesProveedorMcp): Promise<ProveedorHerramientasMcp> {
  const { conexion } = opciones;
  const servidor = conexion.nombre;
  if (!SEGMENTO_SERVIDOR.test(servidor)) {
    throw new McpClientError(
      "CONFIG_INVALIDA",
      "El nombre del servidor no es válido para un id de herramienta (minúsculas, dígitos y guion bajo, empieza por letra)",
    );
  }
  const timeoutMs = opciones.timeoutMs ?? TIEMPO_LLAMADA_POR_DEFECTO_MS;
  const maxResultBytes = opciones.maxResultBytes ?? LIMITE_BYTES_POR_DEFECTO;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30_000) {
    throw new McpClientError("CONFIG_INVALIDA", "timeoutMs fuera del rango 100 a 30000");
  }
  if (!Number.isInteger(maxResultBytes) || maxResultBytes < 256 || maxResultBytes > 1_000_000) {
    throw new McpClientError("CONFIG_INVALIDA", "maxResultBytes fuera del rango 256 a 1000000");
  }

  const entradas = new Map<string, EntradaHerramienta>();
  const rechazadas: RechazoHerramientaMcp[] = [];
  const publicadas: HerramientaDescubierta[] = await conexion.listTools();

  for (const herramienta of publicadas) {
    const id = `mcp.${servidor}.${herramienta.nombre}`;
    const rechazar = (motivo: string) => rechazadas.push({ nombre: herramienta.nombre, motivo });

    if (!ToolId.safeParse(id).success) {
      rechazar("nombre no admitido por el registro (minúsculas, dígitos y guion bajo, empieza por letra)");
      continue;
    }
    if (entradas.has(id)) {
      rechazar("nombre repetido dentro del mismo servidor");
      continue;
    }
    const preparado = prepararEsquema(herramienta.inputSchema);
    if (!preparado.ok) {
      rechazar(preparado.motivo);
      continue;
    }

    const descripcionCruda = herramienta.descripcion?.trim() ?? "";
    const candidata = {
      id,
      origen: "mcp" as const,
      descripcion: (descripcionCruda || `Herramienta MCP ${herramienta.nombre}`).slice(0, MAX_DESCRIPCION),
      inputSchema: preparado.value.esquema,
      readOnly: herramienta.readOnly,
      timeoutMs,
      maxResultBytes,
    };
    const definicion = ToolDefinition.safeParse(candidata);
    if (!definicion.success) {
      rechazar("definición no admitida por el registro");
      continue;
    }
    entradas.set(id, {
      definicion: { ...definicion.data, disponibleParaAgentesCliente: herramienta.readOnly },
      nombreMcp: herramienta.nombre,
      declaraOrganizacion: preparado.value.declaraOrganizacion,
    });
  }

  const porId = (id: string) => entradas.get(id);

  return {
    origen: "mcp",
    servidor,
    rechazadas,

    list: () => [...entradas.values()].map((e) => e.definicion),

    disponibleParaAgentesCliente: (id) => porId(id)?.definicion.disponibleParaAgentesCliente ?? false,

    async call(id, args, ctx): Promise<RegistryOutcome<ResultadoHerramientaMcp>> {
      const entrada = porId(id);
      if (!entrada) return { ok: false, code: "UNKNOWN_TOOL", message: "Herramienta no registrada" };

      if (!entrada.definicion.disponibleParaAgentesCliente && ctx.agenteDeCliente) {
        return { ok: false, code: "HERRAMIENTA_NO_DISPONIBLE", message: "Herramienta no disponible para agentes de cliente" };
      }

      // El adaptador valida otra vez: no depende de que el llamador haya pasado por el registro.
      if (validateAgainstSchema(entrada.definicion.inputSchema, args).length > 0) {
        return { ok: false, code: "INVALID_ARGUMENTS", message: `Argumentos no válidos para ${id}` };
      }

      const argumentos: Record<string, unknown> = { ...(args as Record<string, unknown>) };
      delete argumentos.organizationId;
      if (entrada.declaraOrganizacion) {
        if (!ctx.organizationId) return { ok: false, code: "CONTEXTO_INCOMPLETO", message: "Falta la organización del contexto" };
        argumentos.organizationId = ctx.organizationId;
      }

      try {
        const crudo = await conexion.callTool(entrada.nombreMcp, argumentos, {
          tiempoMaxMs: entrada.definicion.timeoutMs,
          limiteBytes: entrada.definicion.maxResultBytes,
        });
        const ajustado = ajustarAlTope(crudo, entrada.definicion.maxResultBytes);
        if (!ajustado) return { ok: false, code: "RESULT_TOO_LARGE", message: "El resultado no cabe en el tope de bytes" };
        return { ok: true, value: ajustado };
      } catch (error) {
        if (error instanceof McpClientError && error.codigo === "TIEMPO_AGOTADO") {
          return { ok: false, code: "TOOL_TIMEOUT", message: `La herramienta no respondió en ${entrada.definicion.timeoutMs} ms` };
        }
        return { ok: false, code: "TOOL_FAILED", message: "La herramienta MCP falló" };
      }
    },
  };
}
