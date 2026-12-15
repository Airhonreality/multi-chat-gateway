import { z } from "zod";
import type { JsonSchemaNode } from "@agency/contracts";
import type { CatalogItem, Project } from "../domain";
import type { CatalogRepository, ProjectRepository } from "../application";
import type { Clock } from "../ports";
import type { DocumentSearchPort, TimerPort } from "./ports";
import { extractFigures, normalizeUnit, type Figure } from "./grounding";
import { createToolRegistry, type ToolProvider } from "./tool-registry";
import { systemTimers } from "./timeout";

/**
 * Herramientas de solo lectura del generador. `organizationId` y `projectId` vienen del
 * contexto del servidor; el modelo nunca los proporciona (ver docs/04, sección 3).
 */
export const TOOL_NAMES = ["catalog_search", "catalog_get", "quote_preview", "docs_search", "project_status"] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

const CatalogSearchArgs = z.object({
  query: z.string().trim().min(1).max(120),
  limit: z.number().int().min(1).max(10).optional(),
});
const CatalogGetArgs = z.object({ id: z.uuid() });
const QuotePreviewArgs = z.object({
  lines: z
    .array(z.object({ catalogItemId: z.uuid(), quantity: z.number().positive().max(10_000) }))
    .min(1)
    .max(20),
});
const DocsSearchArgs = z.object({
  query: z.string().trim().min(1).max(200),
  limit: z.number().int().min(1).max(5).optional(),
});
const NoArgs = z.object({}).strict();

/** Esquemas de argumentos expuestos al modelo (se convierten a JSON Schema en el adaptador). */
export const TOOL_ARGUMENT_SCHEMAS: Record<ToolName, z.ZodType> = {
  catalog_search: CatalogSearchArgs,
  catalog_get: CatalogGetArgs,
  quote_preview: QuotePreviewArgs,
  docs_search: DocsSearchArgs,
  project_status: NoArgs,
};

export const TOOL_DESCRIPTIONS: Record<ToolName, string> = {
  catalog_search: "Busca productos del catálogo activo. Devuelve id, nombre, SKU y precio en unidades menores.",
  catalog_get: "Devuelve el detalle de un producto del catálogo por id.",
  quote_preview: "Calcula el total de unas líneas con precios vigentes. No crea cotización.",
  docs_search: "Busca fragmentos de documentos de la organización.",
  project_status: "Devuelve el estado del proyecto del contacto actual.",
};

export interface ToolResult {
  tool: ToolName;
  /** Datos serializables a JSON (los importes van como cadenas). */
  data: unknown;
  /** Cifras que el validador puede verificar en el texto del borrador. */
  figures: Figure[];
  /** Identificadores de producto devueltos (para GROUNDING_PRODUCT). */
  skus: string[];
  /** Fuentes desactualizadas detectadas en este resultado. */
  staleSources: number;
}

export interface ToolContext {
  organizationId: string;
  /** Proyecto del contacto de la conversación, o null. Lo fija el servidor. */
  projectId: string | null;
  clock: Clock;
  catalog: CatalogRepository;
  projects: ProjectRepository;
  documents: DocumentSearchPort;
  staleAfterDays: number;
}

export type ToolOutcome =
  | { ok: true; value: ToolResult }
  | { ok: false; code: string; message: string };

const DAY_MS = 24 * 60 * 60 * 1000;

function ageInDays(item: CatalogItem, now: Date): number {
  if (!item.sourceUpdatedAt) return Number.POSITIVE_INFINITY;
  return Math.floor((now.getTime() - item.sourceUpdatedAt.getTime()) / DAY_MS);
}

function itemView(item: CatalogItem, now: Date, staleAfterDays: number) {
  const ageDays = ageInDays(item, now);
  return {
    id: item.id,
    sku: item.sku,
    name: item.name,
    unit: item.unit,
    priceMinor: item.priceMinor === null ? null : item.priceMinor.toString(),
    currency: item.currency,
    status: item.status,
    sourceAgeDays: Number.isFinite(ageDays) ? ageDays : null,
    stale: ageDays > staleAfterDays,
  };
}

function itemFigures(item: CatalogItem, now: Date): Figure[] {
  if (item.priceMinor === null) return [];
  return [
    {
      kind: "money",
      amountMinor: Number(item.priceMinor),
      currency: item.currency,
      ageDays: ageInDays(item, now),
    },
  ];
}

function staleCount(items: CatalogItem[], now: Date, staleAfterDays: number): number {
  return items.filter((i) => ageInDays(i, now) > staleAfterDays).length;
}

async function catalogSearch(args: z.infer<typeof CatalogSearchArgs>, ctx: ToolContext): Promise<ToolResult> {
  const now = ctx.clock.now();
  const items = (await ctx.catalog.search(ctx.organizationId, args.query, args.limit ?? 5)).filter(
    (i) => i.status === "active",
  );
  return {
    tool: "catalog_search",
    data: { items: items.map((i) => itemView(i, now, ctx.staleAfterDays)) },
    figures: items.flatMap((i) => itemFigures(i, now)),
    skus: items.flatMap((i) => (i.sku ? [i.sku] : [])),
    staleSources: staleCount(items, now, ctx.staleAfterDays),
  };
}

async function catalogGet(args: z.infer<typeof CatalogGetArgs>, ctx: ToolContext): Promise<ToolOutcome> {
  const now = ctx.clock.now();
  const item = await ctx.catalog.getById(args.id, ctx.organizationId);
  if (!item) return { ok: false, code: "CATALOG_ITEM_NOT_FOUND", message: "Producto no encontrado" };
  return {
    ok: true,
    value: {
      tool: "catalog_get",
      data: { item: itemView(item, now, ctx.staleAfterDays) },
      figures: itemFigures(item, now),
      skus: item.sku ? [item.sku] : [],
      staleSources: staleCount([item], now, ctx.staleAfterDays),
    },
  };
}

async function quotePreview(args: z.infer<typeof QuotePreviewArgs>, ctx: ToolContext): Promise<ToolOutcome> {
  const now = ctx.clock.now();
  const figures: Figure[] = [];
  const lines: Array<Record<string, unknown>> = [];
  const items: CatalogItem[] = [];
  let currency: string | null = null;
  let subtotal = 0;

  for (const line of args.lines) {
    const item = await ctx.catalog.getById(line.catalogItemId, ctx.organizationId);
    if (!item) return { ok: false, code: "CATALOG_ITEM_NOT_FOUND", message: "Producto no encontrado" };
    if (item.status !== "active") return { ok: false, code: "CATALOG_ITEM_UNAVAILABLE", message: "Producto no disponible" };
    if (item.priceMinor === null || item.currency === null) {
      return { ok: false, code: "PRICE_UNAVAILABLE", message: "Producto sin precio vigente" };
    }
    if (currency !== null && currency !== item.currency) {
      return { ok: false, code: "CURRENCY_MISMATCH", message: "Las líneas usan monedas distintas" };
    }
    currency = item.currency;
    items.push(item);

    const unitPrice = Number(item.priceMinor);
    const lineTotal = Math.round(unitPrice * line.quantity);
    subtotal += lineTotal;
    figures.push(
      { kind: "money", amountMinor: unitPrice, currency: item.currency, ageDays: ageInDays(item, now) },
      { kind: "money", amountMinor: lineTotal, currency: item.currency, ageDays: ageInDays(item, now) },
      { kind: "quantity", value: line.quantity, unit: normalizeUnit(item.unit ?? "pieza"), ageDays: null, commitment: false },
    );
    lines.push({
      catalogItemId: item.id,
      sku: item.sku,
      name: item.name,
      quantity: line.quantity,
      unitPriceMinor: unitPrice.toString(),
      lineTotalMinor: lineTotal.toString(),
    });
  }
  figures.push({ kind: "money", amountMinor: subtotal, currency, ageDays: null });

  return {
    ok: true,
    value: {
      tool: "quote_preview",
      data: {
        currency,
        lines,
        subtotalMinor: subtotal.toString(),
        taxMinor: "0",
        totalMinor: subtotal.toString(),
        note: "Vista previa sin cotización creada. Impuestos pendientes de reglas de precios (E10).",
      },
      figures,
      skus: items.flatMap((i) => (i.sku ? [i.sku] : [])),
      staleSources: staleCount(items, now, ctx.staleAfterDays),
    },
  };
}

async function docsSearch(args: z.infer<typeof DocsSearchArgs>, ctx: ToolContext): Promise<ToolResult> {
  const chunks = await ctx.documents.search(ctx.organizationId, args.query, args.limit ?? 3);
  return {
    tool: "docs_search",
    data: { chunks: chunks.map((c) => ({ text: c.text, sourceLocator: c.sourceLocator })) },
    figures: chunks.flatMap((c) => extractFigures(c.text)),
    skus: [],
    staleSources: 0,
  };
}

async function projectStatus(ctx: ToolContext): Promise<ToolResult> {
  const projects: Project[] = await ctx.projects.listByOrganization(ctx.organizationId);
  const project = ctx.projectId ? projects.find((p) => p.id === ctx.projectId) ?? null : null;
  return {
    tool: "project_status",
    data: {
      project: project
        ? {
            name: project.name,
            kind: project.kind,
            status: project.status,
            dueDate: typeof project.metadata === "object" && project.metadata !== null && "dueDate" in project.metadata
              ? String((project.metadata as { dueDate: unknown }).dueDate)
              : null,
          }
        : null,
    },
    figures: [],
    skus: [],
    staleSources: 0,
  };
}

/**
 * Implementación de una herramienta interna. Valida los argumentos del modelo con Zod; un argumento
 * inválido devuelve error y no toca los repositorios.
 */
async function executeInternal(name: ToolName, rawArgs: unknown, ctx: ToolContext): Promise<ToolOutcome> {
  const schema = TOOL_ARGUMENT_SCHEMAS[name];
  const parsed = schema.safeParse(rawArgs);
  if (!parsed.success) {
    return { ok: false, code: "INVALID_ARGUMENTS", message: `Argumentos no válidos para ${name}` };
  }
  switch (name) {
    case "catalog_search":
      return { ok: true, value: await catalogSearch(parsed.data as z.infer<typeof CatalogSearchArgs>, ctx) };
    case "catalog_get":
      return catalogGet(parsed.data as z.infer<typeof CatalogGetArgs>, ctx);
    case "quote_preview":
      return quotePreview(parsed.data as z.infer<typeof QuotePreviewArgs>, ctx);
    case "docs_search":
      return { ok: true, value: await docsSearch(parsed.data as z.infer<typeof DocsSearchArgs>, ctx) };
    case "project_status":
      return { ok: true, value: await projectStatus(ctx) };
  }
}

/* ------------------------------------------------------------------ */
/*  Registro: las herramientas internas son el origen "interna".       */
/* ------------------------------------------------------------------ */

const INTERNAL_PREFIX = "interna.";
/** Tiempo máximo por herramienta interna. Las consultas locales no deberían acercarse. */
const INTERNAL_TIMEOUT_MS = 3000;
const INTERNAL_MAX_RESULT_BYTES = 256_000;

/**
 * JSON Schema de entrada de cada herramienta. Es un filtro previo y deliberadamente igual o más
 * amplio que los esquemas Zod (que siguen siendo la autoridad): por eso no cambia ningún resultado.
 */
const INTERNAL_INPUT_SCHEMAS: Record<ToolName, JsonSchemaNode> = {
  catalog_search: {
    type: "object",
    properties: {
      query: { type: "string", minLength: 1, maxLength: 400 },
      limit: { type: "integer", minimum: 1, maximum: 10 },
    },
    required: ["query"],
    additionalProperties: true,
  },
  catalog_get: {
    type: "object",
    properties: { id: { type: "string", minLength: 1 } },
    required: ["id"],
    additionalProperties: true,
  },
  quote_preview: {
    type: "object",
    properties: {
      lines: {
        type: "array",
        minItems: 1,
        maxItems: 20,
        items: {
          type: "object",
          properties: {
            catalogItemId: { type: "string", minLength: 1 },
            quantity: { type: "number", exclusiveMinimum: 0, maximum: 10_000 },
          },
          required: ["catalogItemId", "quantity"],
          additionalProperties: true,
        },
      },
    },
    required: ["lines"],
    additionalProperties: true,
  },
  docs_search: {
    type: "object",
    properties: {
      query: { type: "string", minLength: 1, maxLength: 400 },
      limit: { type: "integer", minimum: 1, maximum: 5 },
    },
    required: ["query"],
    additionalProperties: true,
  },
  project_status: { type: "object", properties: {}, additionalProperties: false },
};

/** Proveedor del origen "interna". Sin estado: el contexto de cada llamada llega por parámetro. */
export const internalToolProvider: ToolProvider<ToolContext, ToolResult> = {
  origen: "interna",
  list: () =>
    TOOL_NAMES.map((name) => ({
      id: `${INTERNAL_PREFIX}${name}`,
      origen: "interna" as const,
      descripcion: TOOL_DESCRIPTIONS[name],
      inputSchema: INTERNAL_INPUT_SCHEMAS[name],
      readOnly: true,
      timeoutMs: INTERNAL_TIMEOUT_MS,
      maxResultBytes: INTERNAL_MAX_RESULT_BYTES,
    })),
  call: (id, args, ctx) => executeInternal(id.slice(INTERNAL_PREFIX.length) as ToolName, args, ctx),
};

/**
 * Ejecuta una herramienta interna a través del registro: id `interna.<nombre>`, validación previa
 * contra el JSON Schema, tiempo máximo y tope de bytes. Un error de argumentos devuelve el mismo
 * código y mensaje que antes.
 */
export async function runTool(
  name: ToolName,
  rawArgs: unknown,
  ctx: ToolContext,
  timers: TimerPort = systemTimers,
): Promise<ToolOutcome> {
  const registry = createToolRegistry<ToolContext, ToolResult>([internalToolProvider], { timers });
  const out = await registry.call(`${INTERNAL_PREFIX}${name}`, rawArgs, ctx);
  if (out.ok) return { ok: true, value: out.value };
  if (out.code === "INVALID_ARGUMENTS") {
    return { ok: false, code: out.code, message: `Argumentos no válidos para ${name}` };
  }
  return { ok: false, code: out.code, message: out.message };
}

/** Llamada ejecutada en un turno, con su resultado (la trazabilidad se guarda en ai_runs). */
export interface ToolCallRecord {
  name: ToolName;
  args: unknown;
  result: ToolResult;
  latencyMs: number;
}
