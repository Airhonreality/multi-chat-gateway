import {
  CLAVE_FLUJO_ACTIVO,
  catalogoDeLectura,
  contextoDeFlujo,
  createToolRegistry,
  ejecutarTurnoFlujo,
  internalToolProvider,
  type CatalogRepository,
  type Clock,
  type ContextoTurnoFlujo,
  type DocumentSearchPort,
  type FlowObserver,
  type FlujosPort,
  type HerramientaOmitida,
  type LLMPort,
  type PricingByRole,
  type ProjectRepository,
  type SecretsPort,
  type SeleccionFlujo,
  type TimerPort,
  type ToolProvider,
  type ToolRegistry,
} from "@agency/core";
import type { AgentDefinition, FlowDefinition } from "@agency/contracts";
import { MOCK_AI_CONFIG } from "@agency/mock";
import { AgentRepository, FlowRepository, ToolSourceRepository, type Db, type ToolSourceWithTools } from "@agency/db";
import { OpenAICompatibleLLM, listModels, type ProviderFetchLike as FetchLike, type ProviderModel } from "@agency/llm-provider";
import { readAiConnections, type AiInstancePort } from "../../app/ajustes/ia/service";
import type { AiConnection } from "../../app/ajustes/ia/profiles";
import { abrirFuenteMcpParaTurno, type FuenteMcpTurno } from "./flujos-mcp";
import { abrirFuenteBdParaTurno, type FuenteBdAbrir } from "./flujos-bd";

/*
 * Motor de flujos publicados (docs/decisions/e14-agentes-mcp.md, secciones 3, 5 y 6).
 *
 * - `crearFlujosTurno`: selección del flujo activo para cada mensaje entrante. Sin flujo activo
 *   devuelve `sin_flujo` y el pipeline E9 responde igual que antes. Cualquier problema de la
 *   configuración devuelve `fallback` con motivo; nunca impide responder.
 * - `probarFlujo`: ejecución de prueba de la CLI. Lee la base, llama al proveedor y no escribe nada.
 *
 * Lo usan la función de Inngest (apps/web) y `pnpm agentes flujos probar`. Sin dependencias de
 * Next.js: la CLI lo carga con tsx.
 */

/** Tope de tokens de salida de cada llamada del flujo (límite del proveedor y del coste). */
export const FLUJO_MAX_TOKENS = 1024;
/** Tope de tokens de la prueba de la CLI: modelo barato, respuestas cortas. */
export const PRUEBA_MAX_TOKENS = 512;
const PRUEBA_TIMEOUT_MS = 60_000;

/** Error con motivo seguro (sin valores de secretos ni de la base). Se registra y el turno sigue en E9. */
export class MotivoFlujo extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MotivoFlujo";
  }
}

export interface DependenciasFlujos {
  db: Db;
  instance: AiInstancePort;
  secretos: SecretsPort;
  catalog: CatalogRepository;
  projects: ProjectRepository;
  documents: DocumentSearchPort;
  clock: Clock;
  timers: TimerPort;
  fetch: FetchLike;
  /** Variables de entorno del proceso (referencias MCP y comandos permitidos). */
  entorno: Readonly<Record<string, string | undefined>>;
  /** Presupuesto de tiempo por llamada de cada agente lo fija el flujo; esto solo fija el tope de tokens. */
  maxTokens?: number;
}

/** Flujo publicado con sus agentes publicados, listo para ejecutar. */
interface CargaFlujo {
  slug: string;
  flujoId: string;
  flowVersionId: string;
  version: number;
  graph: FlowDefinition;
  agentes: AgentDefinition[];
  versiones: Array<{ slug: string; version: number }>;
}

/** Slug del flujo activo (app_settings), o null si no hay. */
export async function leerFlujoActivo(instance: Pick<DependenciasFlujos["instance"], "getSetting">): Promise<string | null> {
  const valor = await instance.getSetting<{ slug?: unknown }>(CLAVE_FLUJO_ACTIVO);
  return typeof valor?.slug === "string" && valor.slug !== "" ? valor.slug : null;
}

async function cargarFlujo(deps: DependenciasFlujos, organizationId: string, slug: string): Promise<CargaFlujo> {
  const flows = new FlowRepository(deps.db);
  const registro = (await flows.list(organizationId)).find((r) => r.slug === slug);
  if (!registro) throw new MotivoFlujo(`No existe el flujo ${slug}`);
  const publicada = await flows.getPublishedVersion(organizationId, registro.id);
  if (!publicada) throw new MotivoFlujo(`El flujo ${slug} no tiene versión publicada`);

  const agents = new AgentRepository(deps.db);
  const listaAgentes = await agents.list(organizationId);
  const agentes: AgentDefinition[] = [];
  const versiones: Array<{ slug: string; version: number }> = [];
  for (const agenteSlug of new Set(publicada.graph.nodos.map((n) => n.agenteId))) {
    const registroAgente = listaAgentes.find((a) => a.slug === agenteSlug);
    if (!registroAgente) throw new MotivoFlujo(`Falta el agente ${agenteSlug} del flujo ${slug}`);
    const version = await agents.getPublishedVersion(organizationId, registroAgente.id);
    if (!version) throw new MotivoFlujo(`El agente ${agenteSlug} no tiene versión publicada`);
    agentes.push(version.config);
    versiones.push({ slug: agenteSlug, version: version.version });
  }
  return {
    slug,
    flujoId: registro.id,
    flowVersionId: publicada.id,
    version: publicada.version,
    graph: publicada.graph,
    agentes,
    versiones,
  };
}

interface HerramientasTurno {
  proveedores: Array<ToolProvider<ContextoTurnoFlujo, unknown>>;
  omitidas: HerramientaOmitida[];
  liberar: () => Promise<void>;
}

/**
 * Herramientas de un turno: las internas (siempre), las de las fuentes MCP habilitadas y las de la
 * fuente base_datos habilitada. Una fuente que no se puede abrir no tumba el turno: queda en
 * `omitidas` con su motivo.
 */
async function herramientasDelTurno(deps: DependenciasFlujos, organizationId: string): Promise<HerramientasTurno> {
  const fuentes = await new ToolSourceRepository(deps.db).list(organizationId);
  return herramientasDeFuentes(deps, organizationId, fuentes);
}

/** Construye las herramientas del turno a partir de las fuentes ya leídas (exportada para las pruebas). */
export async function herramientasDeFuentes(
  deps: Pick<DependenciasFlujos, "entorno" | "secretos"> & { abrirBaseDatos?: FuenteBdAbrir },
  organizationId: string,
  fuentes: ToolSourceWithTools[],
): Promise<HerramientasTurno> {
  const proveedores: Array<ToolProvider<ContextoTurnoFlujo, unknown>> = [internalToolProvider];
  const omitidas: HerramientaOmitida[] = [];
  const cierres: Array<() => Promise<void>> = [];
  for (const { source, tools } of fuentes) {
    if (!source.enabled || (source.kind !== "mcp" && source.kind !== "base_datos")) continue;
    const habilitadas = tools.filter((t) => t.enabled).map((t) => ({ id: t.toolId, readOnly: t.readOnly }));
    if (habilitadas.length === 0) continue;
    if (source.kind === "base_datos") {
      const abierta = await abrirFuenteBdParaTurno(
        { nombre: source.name, config: source.config, secretRefs: source.secretRefs, habilitadas },
        { organizationId, secretos: deps.secretos, ...(deps.abrirBaseDatos ? { abrir: deps.abrirBaseDatos } : {}) },
      );
      if (abierta.kind === "omitida") {
        omitidas.push({ origen: `base_datos.${source.name}`, motivo: abierta.motivo }, ...abierta.omitidas);
        continue;
      }
      proveedores.push(abierta.proveedor);
      omitidas.push(...abierta.omitidas);
      cierres.push(abierta.liberar);
      continue;
    }
    const fuente: FuenteMcpTurno = { nombre: source.name, config: source.config, habilitadas };
    const abierta = await abrirFuenteMcpParaTurno(fuente, { entorno: deps.entorno });
    if (abierta.kind === "omitida") {
      omitidas.push({ origen: `mcp.${source.name}`, motivo: abierta.motivo });
      continue;
    }
    proveedores.push(abierta.proveedor);
    omitidas.push(...abierta.omitidas);
    cierres.push(abierta.liberar);
  }
  return {
    proveedores,
    omitidas,
    liberar: async () => {
      for (const cerrar of cierres) await cerrar().catch(() => undefined);
    },
  };
}

/** Una conexión de IA y su clave en claro, leída una vez por turno. La clave nunca sale de aquí. */
async function leerClave(deps: DependenciasFlujos, organizationId: string, conexion: AiConnection): Promise<string> {
  let clave: string;
  try {
    clave = await deps.secretos.get({ organizationId, name: conexion.secretName });
  } catch {
    throw new MotivoFlujo(`No se pudo leer la clave de la conexión ${conexion.name}`);
  }
  if (clave.trim() === "") throw new MotivoFlujo(`La conexión ${conexion.name} no tiene clave guardada`);
  return clave;
}

/** Un adaptador por agente: cada agente lleva su conexión y su modelo. */
async function llmsDeAgentes(deps: DependenciasFlujos, organizationId: string, agentes: AgentDefinition[]): Promise<Map<string, LLMPort>> {
  const conexiones = await readAiConnections(deps.instance);
  const claves = new Map<string, string>();
  const llms = new Map<string, LLMPort>();
  for (const agente of agentes) {
    const conexion = conexiones.find((c) => c.id === agente.modelo.conexionId);
    if (!conexion) throw new MotivoFlujo(`La conexión ${agente.modelo.conexionId} del agente ${agente.id} no existe`);
    let clave = claves.get(conexion.id);
    if (clave === undefined) {
      clave = await leerClave(deps, organizationId, conexion);
      claves.set(conexion.id, clave);
    }
    llms.set(
      agente.id,
      new OpenAICompatibleLLM({
        config: {
          baseUrl: conexion.baseUrl,
          apiKey: clave,
          models: { [agente.modelo.rol]: agente.modelo.nombreModelo },
          timeoutMs: agente.timeoutLlamadaMs,
          maxTokens: deps.maxTokens ?? FLUJO_MAX_TOKENS,
        },
        fetch: deps.fetch,
      }),
    );
  }
  return llms;
}

function motivoDe(error: unknown): string {
  return error instanceof MotivoFlujo ? error.message : "No se pudo preparar el flujo activo";
}

/** Selector del turno: el puerto que usa el pipeline. Ver docs/decisions/e14-agentes-mcp.md. */
export function crearFlujosTurno(deps: DependenciasFlujos): FlujosPort {
  return {
    seleccionar: async (organizationId: string): Promise<SeleccionFlujo> => {
      const slug = await leerFlujoActivo(deps.instance);
      if (slug === null) return { kind: "sin_flujo" };

      let carga: CargaFlujo;
      try {
        carga = await cargarFlujo(deps, organizationId, slug);
      } catch (error) {
        return { kind: "fallback", motivo: motivoDe(error), herramientasOmitidas: [] };
      }

      const herramientas = await herramientasDelTurno(deps, organizationId);
      try {
        const tools: ToolRegistry<ContextoTurnoFlujo, unknown> = createToolRegistry<ContextoTurnoFlujo, unknown>(herramientas.proveedores, {
          timers: deps.timers,
        });
        const catalog = catalogoDeLectura(carga.agentes, tools.list());
        const llms = await llmsDeAgentes(deps, organizationId, carga.agentes);
        return {
          kind: "flujo",
          slug: carga.slug,
          flowVersionId: carga.flowVersionId,
          version: carga.version,
          flow: carga.graph,
          catalog,
          tools,
          llmPara: (agente) => {
            const llm = llms.get(agente.id);
            if (!llm) throw new MotivoFlujo(`Sin modelo para el agente ${agente.id}`);
            return llm;
          },
          agentes: carga.versiones,
          herramientasOmitidas: herramientas.omitidas,
          liberar: herramientas.liberar,
        };
      } catch (error) {
        await herramientas.liberar();
        return { kind: "fallback", motivo: motivoDe(error), herramientasOmitidas: herramientas.omitidas };
      }
    },
  };
}

/* ------------------------------------------------------------------ */
/*  Prueba (CLI)                                                      */
/* ------------------------------------------------------------------ */

export interface PeticionPrueba {
  organizationId: string;
  slug: string;
  mensaje: string;
  /** Modelo a usar. Si falta, el más barato del proveedor que admite herramientas. */
  modelo?: string | undefined;
  /** Id de conexión. Si falta, la del primer agente del flujo. */
  conexionId?: string | undefined;
}

export interface TrazaPrueba {
  flujo: { slug: string; version: number; flowVersionId: string; agentes: Array<{ slug: string; version: number }> };
  modelo: { conexion: string; modelo: string; inputUsdPerMTok: number | null; outputUsdPerMTok: number | null };
  mensaje: string;
  ok: boolean;
  fallo: { codigo: string; nodoId: string | null; mensaje: string } | null;
  respuesta: string | null;
  recorrido: string[];
  nodos: Array<{ nodo: string; agente: string; entrada: string; salida: Record<string, unknown> | null }>;
  aristas: Array<{ desde: string; hacia: string }>;
  herramientas: Array<{ nodo: string; herramienta: string; ok: boolean; codigo: string | null }>;
  hallazgos: Array<{ regla: string; severidad: string }>;
  herramientasOmitidas: HerramientaOmitida[];
  coste: { microUsd: bigint; usdEstimado: number };
  /** Siempre false: la prueba no escribe conversaciones ni envía nada. */
  enviado: false;
}

/** Elige el modelo de prueba: el más barato (gratuito primero) entre los que admiten herramientas. */
export function elegirModeloBarato(modelos: ProviderModel[]): ProviderModel | null {
  const coste = (m: ProviderModel) => (m.inputUsdPerMTok ?? Number.POSITIVE_INFINITY) + (m.outputUsdPerMTok ?? Number.POSITIVE_INFINITY);
  const candidatos = modelos.filter((m) => m.supportsTools && Number.isFinite(coste(m)));
  candidatos.sort((a, b) => coste(a) - coste(b) || a.id.localeCompare(b.id));
  return candidatos[0] ?? null;
}

const microPorMillon = (usd: number | null): number => Math.round((usd ?? 0) * 1_000_000);

/**
 * Ejecuta el flujo publicado contra un mensaje de ejemplo. Lee la base y llama al proveedor; no
 * escribe conversaciones, ni borradores, ni presupuesto, y no envía nada. El modelo es el mismo
 * para todos los roles, con tope de tokens bajo, para acotar el gasto.
 */
export async function probarFlujo(deps: DependenciasFlujos, peticion: PeticionPrueba): Promise<TrazaPrueba> {
  const carga = await cargarFlujo(deps, peticion.organizationId, peticion.slug);
  const conexiones = await readAiConnections(deps.instance);
  const conexionId = peticion.conexionId ?? carga.agentes[0]?.modelo.conexionId;
  const conexion = conexiones.find((c) => c.id === conexionId);
  if (!conexion) throw new MotivoFlujo("No existe la conexión de proveedor del flujo");
  const clave = await leerClave(deps, peticion.organizationId, conexion);

  const listado = await listModels({ baseUrl: conexion.baseUrl, apiKey: clave, timeoutMs: PRUEBA_TIMEOUT_MS, fetch: deps.fetch });
  if (!listado.ok) throw new MotivoFlujo(`El proveedor no devolvió su lista de modelos (${listado.error.code})`);
  const elegido = peticion.modelo
    ? (listado.value.find((m) => m.id === peticion.modelo) ?? { id: peticion.modelo, name: peticion.modelo, contextLength: null, inputUsdPerMTok: null, outputUsdPerMTok: null, supportsTools: true })
    : elegirModeloBarato(listado.value);
  if (!elegido) throw new MotivoFlujo("El proveedor no ofrece ningún modelo con herramientas");

  const llm = new OpenAICompatibleLLM({
    config: {
      baseUrl: conexion.baseUrl,
      apiKey: clave,
      models: { analyzer: elegido.id, generator: elegido.id, validator: elegido.id },
      timeoutMs: PRUEBA_TIMEOUT_MS,
      maxTokens: PRUEBA_MAX_TOKENS,
    },
    fetch: deps.fetch,
  });
  const precio = { inputPerMTokMicroUsd: microPorMillon(elegido.inputUsdPerMTok), outputPerMTokMicroUsd: microPorMillon(elegido.outputUsdPerMTok) };
  const pricing: PricingByRole = { analyzer: precio, generator: precio, validator: precio };

  const herramientas = await herramientasDelTurno(deps, peticion.organizationId);
  const nodos: TrazaPrueba["nodos"] = [];
  const aristas: TrazaPrueba["aristas"] = [];
  const observador: FlowObserver = {
    nodoIniciado: (e) => nodos.push({ nodo: e.nodoId, agente: e.agenteId, entrada: `${e.instrucciones}\n${e.entrada}`, salida: null }),
    nodoTerminado: (e) => {
      const nodo = nodos.find((n) => n.nodo === e.nodoId && n.salida === null);
      if (nodo) nodo.salida = e.salida;
    },
    aristaTomada: (e) => aristas.push(e),
  };
  try {
    const registro = createToolRegistry<ContextoTurnoFlujo, unknown>(herramientas.proveedores, { timers: deps.timers });
    const resultado = await ejecutarTurnoFlujo({
      flow: carga.graph,
      catalog: catalogoDeLectura(carga.agentes, registro.list()),
      tools: registro,
      llmPara: () => llm,
      contexto: contextoDeFlujo(carga.agentes, {
        customerText: peticion.mensaje,
        window: [],
        contactName: null,
        contactSegment: null,
        projectName: null,
      }),
      texto: peticion.mensaje,
      toolContext: {
        organizationId: peticion.organizationId,
        projectId: null,
        clock: deps.clock,
        catalog: deps.catalog,
        projects: deps.projects,
        documents: deps.documents,
        staleAfterDays: MOCK_AI_CONFIG.staleAfterDays,
        agenteDeCliente: true,
      },
      clock: deps.clock,
      timers: deps.timers,
      pricing,
      registrarCoste: async () => undefined,
      validacion: {
        prohibitedTerms: MOCK_AI_CONFIG.persona.prohibitedTerms,
        language: MOCK_AI_CONFIG.language,
        maxTextLength: MOCK_AI_CONFIG.channelMaxTextLength,
        allowedDigits: [],
        internalNotes: null,
        staleAfterDays: MOCK_AI_CONFIG.staleAfterDays,
      },
      observador,
    });
    // Mismo cálculo que el pipeline: estimación por tokens (texto / 4) y precio del modelo elegido.
    const costeMicro = resultado.costeMicroUsd;
    return {
      flujo: { slug: carga.slug, version: carga.version, flowVersionId: carga.flowVersionId, agentes: carga.versiones },
      modelo: { conexion: conexion.name, modelo: elegido.id, inputUsdPerMTok: elegido.inputUsdPerMTok, outputUsdPerMTok: elegido.outputUsdPerMTok },
      mensaje: peticion.mensaje,
      ok: resultado.ok,
      fallo: resultado.fallo,
      respuesta: resultado.replyText,
      recorrido: resultado.recorrido,
      nodos,
      aristas,
      herramientas: resultado.llamadas.map((l) => ({ nodo: l.nodoId, herramienta: l.herramienta, ok: l.ok, codigo: l.codigo })),
      hallazgos: resultado.hallazgos.map((h) => ({ regla: h.ruleCode, severidad: h.severity })),
      herramientasOmitidas: herramientas.omitidas,
      coste: { microUsd: costeMicro, usdEstimado: Number(costeMicro) / 1_000_000 },
      enviado: false,
    };
  } finally {
    await herramientas.liberar();
  }
}
