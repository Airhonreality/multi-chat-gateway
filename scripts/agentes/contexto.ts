/*
 * Dependencias de `pnpm agentes`. `abrirContexto` conecta la CLI con la misma base, los mismos
 * repositorios y los mismos servicios de ajustes de IA que usa la app. Las acciones de los grupos
 * reciben `Dependencias` ya construidas, así que se prueban con dependencias falsas.
 */
import { existsSync, readFileSync } from "node:fs";
import type { ProviderFetchLike, ProviderModel } from "../../packages/llm-provider/src/index";
import type { McpDiscoveryPort } from "../../packages/core/src/agents-admin/ports";
import type { BaseDatosPort } from "../../packages/core/src/agents-admin/base-datos";
import type { AgentesAdminDeps } from "../../packages/core/src/agents-admin/ports";
import { AgentesUnitOfWork, AgentRepository, FlowRepository, ToolSourceRepository } from "../../packages/db/src/agents-repo";
import { createLiveContainer } from "../../packages/db/src/live-container";
import { parseMasterKey } from "../../packages/db/src/secrets-crypto";
import { createMcpDiscovery } from "../../packages/mcp-client/src/descubrimiento";
import { crearPuertoBaseDatos } from "../../packages/db/src/base-datos-fuente";
import {
  editarConexion,
  listSavedConnectionModels,
  probeSavedConnection,
  quitarConexion,
  readAiConnections,
  readAiSettings,
  registrarConexion,
  type AiDeps,
  type CambiosConexion,
  type DatosConexionRegistro,
  type RegistroResultado,
} from "../../apps/web/src/app/ajustes/ia/service";
export type { CambiosConexion, DatosConexionRegistro, RegistroResultado } from "../../apps/web/src/app/ajustes/ia/service";
import type { AiConnection, AiSettings } from "../../apps/web/src/app/ajustes/ia/profiles";
import { leerFlujoActivo, probarFlujo, type TrazaPrueba } from "../../apps/web/src/lib/ai/flujos";
import { CLAVE_FLUJO_ACTIVO } from "../../packages/core/src/flows/turno";
import { systemTimers } from "../../packages/core/src/ai/timeout";
import { CliError, EXIT, ocultarValores } from "./cli";
import { comandosPermitidosDesde, resolverConfigMcp } from "./mcp-config";

/* ------------------------------------------------------------------ */
/*  Puertos de los grupos                                              */
/* ------------------------------------------------------------------ */

export type ResultadoProveedor = { ok: true; detail: string } | { ok: false; error: string };

/** Lo que los grupos necesitan de los proveedores de IA. Nunca devuelve claves. */
export interface ProveedoresPort {
  conexiones(): Promise<AiConnection[]>;
  ajustes(): Promise<AiSettings>;
  probar(conexionId: string, modelo?: string): Promise<ResultadoProveedor>;
  modelos(conexionId: string): Promise<{ ok: true; modelos: ProviderModel[]; nombre: string } | { ok: false; error: string }>;
  /** Si el secreto existe y no está revocado. Nunca lee su valor. */
  secretoExiste(nombre: string): Promise<boolean>;
  agregar(datos: DatosConexionRegistro & { reemplazar: boolean }): Promise<RegistroResultado>;
  editar(conexionId: string, cambios: CambiosConexion): Promise<RegistroResultado>;
  /** Quita la conexión de ai_connections. No borra el secreto. */
  quitar(conexionId: string): Promise<RegistroResultado>;
}

/** Flujo activo de la organización y prueba de ejecución (`pnpm agentes flujos ...`). */
export interface FlujosCliPort {
  activo(): Promise<string | null>;
  activar(slug: string): Promise<void>;
  desactivar(): Promise<void>;
  probar(peticion: { slug: string; mensaje: string; modelo?: string | undefined; conexion?: string | undefined }): Promise<TrazaPrueba>;
}

export interface Dependencias {
  organizationId: string;
  membershipId: string | null;
  admin: AgentesAdminDeps;
  discovery: McpDiscoveryPort;
  /** Introspección de las bases de las fuentes base_datos (solo metadatos; la cadena sale del secreto por nombre). */
  baseDatos: BaseDatosPort;
  proveedores: ProveedoresPort;
  motorFlujos: FlujosCliPort;
  /** Variables de entorno (ya con .env.local cargado). Las referencias MCP se resuelven aquí. */
  entorno: Readonly<Record<string, string | undefined>>;
  leerArchivo(ruta: string): Promise<string>;
}

/* ------------------------------------------------------------------ */
/*  Carga de .env.local                                                */
/* ------------------------------------------------------------------ */

/** Lee `KEY=valor` de un archivo sin sobrescribir lo que ya esté en el entorno (mismo criterio que la app). */
export function cargarEntornoLocal(archivo: string, destino: Record<string, string | undefined>): void {
  if (!existsSync(archivo)) return;
  for (const raw of readFileSync(archivo, "utf8").split(/\r?\n/)) {
    const linea = raw.trim();
    if (!linea || linea.startsWith("#")) continue;
    const idx = linea.indexOf("=");
    if (idx <= 0) continue;
    const clave = linea.slice(0, idx).trim();
    let valor = linea.slice(idx + 1).trim();
    if (/^(['"]).*\1$/.test(valor)) valor = valor.slice(1, -1);
    if (destino[clave] === undefined) destino[clave] = valor;
  }
}

/* ------------------------------------------------------------------ */
/*  Adaptadores reales                                                 */
/* ------------------------------------------------------------------ */

/** Descubrimiento que resuelve `{"desdeEntorno"}` antes de conectar. Lo demás lo hace el adaptador MCP. */
export function descubrimientoConEntorno(base: McpDiscoveryPort, entorno: Readonly<Record<string, string | undefined>>): McpDiscoveryPort {
  return {
    descubrir: (fuente) => {
      if (fuente.kind !== "mcp") return base.descubrir(fuente);
      return base.descubrir({ ...fuente, config: resolverConfigMcp(fuente.config, entorno) });
    },
  };
}

function proveedoresDesde(ai: AiDeps, ctx: { organizationId: string; membershipId: string | null }): ProveedoresPort {
  return {
    conexiones: () => readAiConnections(ai.instance),
    ajustes: () => readAiSettings(ai.instance),
    probar: (conexionId, modelo) => probeSavedConnection(ai, ctx, conexionId, modelo),
    modelos: async (conexionId) => {
      const r = await listSavedConnectionModels(ai, ctx, conexionId);
      return r.ok ? { ok: true, modelos: r.models, nombre: r.connectionName } : r;
    },
    secretoExiste: async (nombre) => (await ai.secrets.meta({ organizationId: ctx.organizationId, name: nombre })) !== null,
    agregar: (datos) => registrarConexion(ai.instance, ctx, datos),
    editar: (conexionId, cambios) => editarConexion(ai.instance, ctx, conexionId, cambios),
    quitar: (conexionId) => quitarConexion(ai.instance, ctx, conexionId),
  };
}

/**
 * Abre la base de `DATABASE_URL` (migrada), el puerto de secretos con `ENCRYPTION_MASTER_KEY` y el
 * propietario de la instancia. Los errores de conexión no muestran la URL ni la clave.
 */
export async function abrirContexto(entorno: Readonly<Record<string, string | undefined>>): Promise<{
  deps: Dependencias;
  cerrar: () => Promise<void>;
}> {
  const databaseUrl = entorno.DATABASE_URL?.trim();
  const masterKeyTexto = entorno.ENCRYPTION_MASTER_KEY?.trim();
  if (!databaseUrl) throw new CliError("CONFIGURACION", "Falta DATABASE_URL (en el entorno o en .env.local).", EXIT.INFRAESTRUCTURA);
  if (!masterKeyTexto) {
    throw new CliError("CONFIGURACION", "Falta ENCRYPTION_MASTER_KEY (en el entorno o en .env.local).", EXIT.INFRAESTRUCTURA);
  }

  let container: Awaited<ReturnType<typeof createLiveContainer>>;
  try {
    container = await createLiveContainer({ databaseUrl, masterKey: parseMasterKey(masterKeyTexto) });
  } catch (error) {
    const texto = error instanceof Error ? error.message : "error desconocido";
    throw new CliError("INFRAESTRUCTURA", `No se pudo abrir la base: ${ocultarValores(texto, [databaseUrl, masterKeyTexto])}`, EXIT.INFRAESTRUCTURA);
  }

  const cerrar = () => container.close();
  try {
    const owner = await container.instance.ownerContext();
    if (!owner) {
      throw new CliError("CONFIGURACION", "La instancia aún no tiene propietario. Completa la instalación antes de usar la CLI.", EXIT.INFRAESTRUCTURA);
    }
    const db = container.client.db;
    const ai: AiDeps = {
      instance: container.instance,
      secrets: container.secretsAdmin!,
      reader: container.secretsPort,
      fetch: ((url, init) => fetch(url, init)) as ProviderFetchLike,
    };
    const flujosDeps = {
      db,
      instance: container.instance,
      secretos: container.secretsPort,
      catalog: container.catalog,
      projects: container.projects,
      documents: container.documents,
      clock: container.clock,
      timers: systemTimers,
      fetch: ai.fetch,
      entorno,
    };
    const deps: Dependencias = {
      organizationId: owner.organizationId,
      membershipId: owner.membershipId,
      admin: {
        agents: new AgentRepository(db),
        flows: new FlowRepository(db),
        tools: new ToolSourceRepository(db),
        unidad: new AgentesUnitOfWork(db),
      },
      motorFlujos: {
        activo: () => leerFlujoActivo(container.instance),
        activar: (slug) => container.instance.setSetting(CLAVE_FLUJO_ACTIVO, { slug }, owner.membershipId),
        desactivar: () => container.instance.setSetting(CLAVE_FLUJO_ACTIVO, { slug: null }, owner.membershipId),
        probar: (peticion) =>
          probarFlujo(flujosDeps, {
            organizationId: owner.organizationId,
            slug: peticion.slug,
            mensaje: peticion.mensaje,
            modelo: peticion.modelo,
            conexionId: peticion.conexion,
          }),
      },
      discovery: descubrimientoConEntorno(
        createMcpDiscovery({ comandosPermitidos: comandosPermitidosDesde(entorno) }),
        entorno,
      ),
      baseDatos: crearPuertoBaseDatos(container.secretsPort),
      proveedores: proveedoresDesde(ai, { organizationId: owner.organizationId, membershipId: owner.membershipId }),
      entorno,
      leerArchivo: async (ruta) => readFileSync(ruta, "utf8"),
    };
    return { deps, cerrar };
  } catch (error) {
    await cerrar();
    throw error;
  }
}
