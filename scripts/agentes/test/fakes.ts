/*
 * Dependencias falsas para las pruebas de `pnpm agentes`. Los repositorios son memoria implementada
 * sobre los puertos de core, así que los casos de uso reales (validación, versiones, idempotencia)
 * se ejecutan de verdad sin base de datos.
 */
import type { AgentDefinition, FlowDefinition } from "../../../packages/contracts/src/agents";
import type {
  AgentRepositoryPort,
  AgenteRegistro,
  AgenteVersionRegistro,
  FlowRepositoryPort,
  FlujoRegistro,
  FlujoVersionRegistro,
  FuenteConHerramientas,
  GuardarFuenteEntrada,
  HerramientaDescubierta,
  HerramientaFuenteRegistro,
  McpDiscoveryPort,
  ToolSourceRepositoryPort,
} from "../../../packages/core/src/agents-admin/ports";
import { contentHash } from "../../../packages/core/src/agents-admin/hash";
import type { Dependencias, FlujosCliPort, ProveedoresPort } from "../contexto";
import type { BaseDatosPort, InspeccionBd, PeticionInspeccion } from "../../../packages/core/src/agents-admin/base-datos";
import {
  editarConexion,
  quitarConexion,
  readAiConnections,
  readAiSettings,
  registrarConexion,
  type AiInstancePort,
} from "../../../apps/web/src/app/ajustes/ia/service";
import { AI_CONNECTIONS_KEY, AI_SETTING_KEY, type AiConnection } from "../../../apps/web/src/app/ajustes/ia/profiles";
import type { TrazaPrueba } from "../../../apps/web/src/lib/ai/flujos";

let secuencia = 0;
const nuevoId = (prefijo: string) => `${prefijo}-${++secuencia}`;

interface FilaEntidad<V> {
  id: string;
  slug: string;
  name: string;
  versiones: V[];
}

function repositorioEntidad<Cfg extends { id: string }, V extends { id: string; version: number; contentHash: string }>(
  crearVersion: (entidadId: string, version: number, config: Cfg, hash: string) => V,
  nombreDe: (config: Cfg) => string,
): {
  filas: FilaEntidad<V>[];
  create: (org: string, input: { config: unknown }) => { entidad: FilaEntidad<V>; version: V };
  publishVersion: (org: string, id: string, input: { config: unknown }) => V;
  getPublishedVersion: (org: string, id: string) => V | null;
  list: () => Array<{ id: string; slug: string; name: string; latestVersion: number }>;
} {
  const filas: FilaEntidad<V>[] = [];
  return {
    filas,
    create(_org, input) {
      const config = input.config as Cfg;
      const id = nuevoId("ent");
      const version = crearVersion(id, 1, config, contentHash(config));
      const fila: FilaEntidad<V> = { id, slug: config.id, name: nombreDe(config), versiones: [version] };
      filas.push(fila);
      return { entidad: fila, version };
    },
    publishVersion(_org, id, input) {
      const fila = filas.find((f) => f.id === id);
      if (!fila) throw new Error(`fila inexistente ${id}`);
      const config = input.config as Cfg;
      const version = crearVersion(id, fila.versiones.length + 1, config, contentHash(config));
      fila.versiones.push(version);
      return version;
    },
    getPublishedVersion(_org, id) {
      const fila = filas.find((f) => f.id === id);
      return fila?.versiones.at(-1) ?? null;
    },
    list() {
      return filas.map((f) => ({ id: f.id, slug: f.slug, name: f.name, latestVersion: f.versiones.length }));
    },
  };
}

export function repoAgentesFalso(): AgentRepositoryPort & { filas: FilaEntidad<AgenteVersionRegistro>[] } {
  const repo = repositorioEntidad<AgentDefinition, AgenteVersionRegistro>(
    (agentId, version, config, hash) => ({ id: nuevoId("av"), agentId, version, config, contentHash: hash }),
    (c) => c.nombre,
  );
  return {
    filas: repo.filas,
    create: async (org, input) => {
      const { entidad, version } = repo.create(org, input);
      const agente: AgenteRegistro = { id: entidad.id, slug: entidad.slug, name: entidad.name, latestVersion: 1 };
      return { agent: agente, version };
    },
    publishVersion: async (org, id, input) => repo.publishVersion(org, id, input),
    getPublishedVersion: async (org, id) => repo.getPublishedVersion(org, id),
    list: async () => repo.list().map((r): AgenteRegistro => ({ ...r, latestVersion: r.latestVersion })),
  };
}

export function repoFlujosFalso(): FlowRepositoryPort & { filas: FilaEntidad<FlujoVersionRegistro>[] } {
  const repo = repositorioEntidad<FlowDefinition, FlujoVersionRegistro>(
    (flowId, version, config, hash) => ({ id: nuevoId("fv"), flowId, version, graph: config, contentHash: hash }),
    (c) => c.nombre,
  );
  return {
    filas: repo.filas,
    create: async (org, input) => {
      const { entidad, version } = repo.create(org, input);
      const flujo: FlujoRegistro = { id: entidad.id, slug: entidad.slug, name: entidad.name, latestVersion: 1 };
      return { flow: flujo, version };
    },
    publishVersion: async (org, id, input) => repo.publishVersion(org, id, input),
    getPublishedVersion: async (org, id) => repo.getPublishedVersion(org, id),
    list: async () => repo.list(),
  };
}

export function repoFuentesFalso(): ToolSourceRepositoryPort & { fuentes: FuenteConHerramientas[] } {
  const fuentes: FuenteConHerramientas[] = [];
  const aRegistro = (f: FuenteConHerramientas): FuenteConHerramientas => ({
    source: { ...f.source, config: structuredClone(f.source.config) },
    tools: f.tools.map((t) => ({ ...t })),
  });
  return {
    fuentes,
    async saveSource(_org, input: GuardarFuenteEntrada) {
      const tools: HerramientaFuenteRegistro[] = input.tools.map((raw) => {
        const t = raw as { toolId: string; inputSchema: HerramientaFuenteRegistro["inputSchema"]; readOnly: boolean; enabled: boolean };
        return { id: nuevoId("tool"), toolId: t.toolId, inputSchema: t.inputSchema, readOnly: t.readOnly, enabled: t.enabled };
      });
      const existente = fuentes.find((f) => f.source.name === input.name);
      const source = {
        id: existente?.source.id ?? nuevoId("src"),
        name: input.name,
        kind: input.kind,
        config: input.config as Record<string, unknown>,
        secretRefs: (input.secretRefs as unknown[]) ?? [],
        enabled: input.enabled ?? true,
      };
      const nueva: FuenteConHerramientas = { source, tools };
      if (existente) fuentes[fuentes.indexOf(existente)] = nueva;
      else fuentes.push(nueva);
      return aRegistro(nueva);
    },
    async getSource(_org, name) {
      const f = fuentes.find((x) => x.source.name === name);
      return f ? aRegistro(f) : null;
    },
    async list() {
      return fuentes.map(aRegistro);
    },
  };
}

/** Descubrimiento falso: devuelve la lista dada o falla. Registra la configuración recibida. */
export function descubrimientoFalso(
  herramientas: HerramientaDescubierta[] | Error,
  registro: Array<Record<string, unknown>> = [],
): McpDiscoveryPort {
  return {
    async descubrir(fuente) {
      registro.push(fuente.config);
      if (herramientas instanceof Error) throw herramientas;
      return herramientas;
    },
  };
}

/**
 * Introspección falsa de una base de solo lectura. Por cada tabla pedida devuelve columnas de
 * prueba (id, estado, total, organization_id). `escritura` y `superusuario` se pueden fijar.
 */
export function baseDatosFalso(
  opciones: { escritura?: string[]; superusuario?: boolean; falla?: boolean; tablas?: Record<string, string[]> } = {},
): BaseDatosPort & { peticiones: PeticionInspeccion[] } {
  const peticiones: PeticionInspeccion[] = [];
  return {
    peticiones,
    async inspeccionar(peticion) {
      peticiones.push(peticion);
      if (opciones.falla) throw new Error("password authentication failed for user x (postgres://u:clave@h)");
      const insp: InspeccionBd = {
        tablas: peticion.tablas.map((nombre) => {
          const columnas = opciones.tablas?.[nombre] ?? ["id", "estado", "total", "organization_id"];
          const tipos: Record<string, InspeccionBd["tablas"][number]["columnas"][number]["tipo"]> = {
            id: "entero",
            estado: "texto",
            total: "numero",
            organization_id: "texto",
          };
          return {
            nombre,
            existe: true,
            columnas: columnas.map((c) => ({ nombre: c, tipo: tipos[c] ?? "texto", legible: true })),
          };
        }),
        escritura: opciones.escritura ?? [],
        superusuario: opciones.superusuario ?? false,
        bypassRls: false,
      };
      return insp;
    },
  };
}

/** Instancia de ajustes en memoria: mismo contrato que InstanceRepository para los ajustes de IA. */
export function instanciaEnMemoria(inicial: Record<string, unknown> = {}) {
  const mapa = new Map<string, unknown>(Object.entries(inicial));
  return {
    mapa,
    getSetting: async <T = unknown>(clave: string): Promise<T | null> => (mapa.has(clave) ? (structuredClone(mapa.get(clave)) as T) : null),
    setSetting: async (clave: string, valor: unknown): Promise<void> => {
      mapa.set(clave, structuredClone(valor));
    },
    addAiProfiles: async (): Promise<void> => undefined,
  };
}

/**
 * Proveedores falsos. Las conexiones y los ajustes viven en una instancia en memoria y las acciones de
 * gestión usan la lógica real del servicio (registrarConexion, editarConexion, quitarConexion).
 * Por defecto hay una conexión "openrouter" activa, con el secreto "ai.openrouter.api_key" guardado.
 * `secretos` lista los nombres de secreto que existen: nunca guarda valores.
 */
export function proveedoresFalsos(
  opciones: { fallaProbar?: boolean; conexiones?: AiConnection[]; activa?: string | null; secretos?: string[] } = {},
): ProveedoresPort & { probadas: string[]; secretos: Set<string>; instancia: ReturnType<typeof instanciaEnMemoria> } {
  const probadas: string[] = [];
  const secretos = new Set<string>(opciones.secretos ?? ["ai.openrouter.api_key"]);
  const conexionesIniciales: AiConnection[] = opciones.conexiones ?? [
    {
      id: "openrouter",
      name: "OpenRouter",
      preset: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      secretName: "ai.openrouter.api_key",
      createdAt: "2026-12-15T00:00:00.000Z",
    },
  ];
  const activa = opciones.activa === undefined ? "openrouter" : opciones.activa;
  const instancia = instanciaEnMemoria({
    [AI_CONNECTIONS_KEY]: { connections: conexionesIniciales },
    [AI_SETTING_KEY]: { connectionId: activa, models: { analyzer: null, generator: null, validator: null }, dailyBudgetUsd: 5 },
  });
  const ctx = { membershipId: "membresia-prueba" };
  return {
    probadas,
    secretos,
    instancia,
    async conexiones() {
      return readAiConnections(instancia as unknown as AiInstancePort);
    },
    async ajustes() {
      return readAiSettings(instancia as unknown as AiInstancePort);
    },
    async probar(conexionId) {
      probadas.push(conexionId);
      if (opciones.fallaProbar) return { ok: false, error: "El proveedor no está disponible ahora." };
      return { ok: true, detail: "La conexión responde. Modelo de prueba: modelo-x." };
    },
    async modelos() {
      return {
        ok: true,
        nombre: "OpenRouter",
        modelos: [
          { id: "vendor/modelo-claude", name: "Claude de prueba", contextLength: 200000, inputUsdPerMTok: 3, outputUsdPerMTok: 15, supportsTools: true },
          { id: "vendor/modelo-simple", name: "Simple", contextLength: null, inputUsdPerMTok: null, outputUsdPerMTok: null, supportsTools: false },
        ],
      };
    },
    async secretoExiste(nombre) {
      return secretos.has(nombre);
    },
    async agregar(datos) {
      return registrarConexion(instancia as unknown as AiInstancePort, ctx, datos);
    },
    async editar(conexionId, cambios) {
      return editarConexion(instancia as unknown as AiInstancePort, ctx, conexionId, cambios);
    },
    async quitar(conexionId) {
      return quitarConexion(instancia as unknown as AiInstancePort, ctx, conexionId);
    },
  };
}

/** Motor de flujos falso: registra activaciones y pruebas. La prueba devuelve la traza dada. */
export function motorFlujosFalso(opciones: { traza?: TrazaPrueba | Error; activo?: string | null } = {}): FlujosCliPort & {
  activoActual: string | null;
  pruebas: Array<{ slug: string; mensaje: string; modelo?: string | undefined; conexion?: string | undefined }>;
} {
  const estado = { activoActual: opciones.activo ?? null, pruebas: [] as Array<{ slug: string; mensaje: string; modelo?: string | undefined; conexion?: string | undefined }> };
  return {
    get activoActual() {
      return estado.activoActual;
    },
    pruebas: estado.pruebas,
    activo: async () => estado.activoActual,
    activar: async (slug) => {
      estado.activoActual = slug;
    },
    desactivar: async () => {
      estado.activoActual = null;
    },
    probar: async (peticion) => {
      estado.pruebas.push(peticion);
      if (opciones.traza instanceof Error) throw opciones.traza;
      if (!opciones.traza) throw new Error("sin traza en el fake");
      return opciones.traza;
    },
  };
}

/** Dependencias completas con archivos virtuales. `archivos` mapea ruta -> contenido JSON o texto. */
export function dependenciasFalsas(
  partes: Partial<Omit<Dependencias, "admin">> & {
    admin?: Partial<Dependencias["admin"]>;
    archivos?: Record<string, string>;
  } = {},
): Dependencias & { agentes: ReturnType<typeof repoAgentesFalso>; flujos: ReturnType<typeof repoFlujosFalso>; fuentes: ReturnType<typeof repoFuentesFalso> } {
  const agentes = repoAgentesFalso();
  const flujos = repoFlujosFalso();
  const fuentes = repoFuentesFalso();
  const archivos = partes.archivos ?? {};
  return {
    organizationId: partes.organizationId ?? "org-prueba",
    membershipId: partes.membershipId ?? "membresia-prueba",
    admin: { agents: agentes, flows: flujos, tools: fuentes, ...partes.admin },
    discovery: partes.discovery ?? descubrimientoFalso([]),
    baseDatos: partes.baseDatos ?? baseDatosFalso(),
    proveedores: partes.proveedores ?? proveedoresFalsos(),
    motorFlujos: partes.motorFlujos ?? motorFlujosFalso(),
    entorno: partes.entorno ?? {},
    leerArchivo: partes.leerArchivo ?? (async (ruta: string) => {
      const contenido = archivos[ruta];
      if (contenido === undefined) throw new Error("ENOENT");
      return contenido;
    }),
    agentes,
    flujos,
    fuentes,
  };
}

/** Escritor que acumula líneas, para afirmar sobre la salida. */
export function escritorDeCaptura() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    escritor: {
      out: (linea: string) => out.push(linea),
      err: (linea: string) => err.push(linea),
    },
    todo: () => [...out, ...err].join("\n"),
  };
}
