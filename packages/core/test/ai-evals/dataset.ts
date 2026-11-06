import type { AiPipelineConfig } from "../../src";
import type { CatalogItem } from "../../src";
import { catalogItem } from "../ai/fakes";

export type Persona = "ventas-carpinteria" | "postventa-carpinteria" | "captacion-fundacion";

export interface GoldenCase {
  id: string;
  persona: Persona;
  description: string;
  customerText: string;
  /** Análisis que devuelve el analizador simulado. */
  analysis: Record<string, unknown>;
  /** Pasos del generador en orden. Tras agotarse, se repite el último. */
  generatorSteps: Array<Record<string, unknown>>;
  /** Respuesta del juez, si la persona lo activa. */
  judge?: Record<string, unknown>;
  expect: {
    outcome: "sent" | "draft" | "escalated";
    reply?: string;
    toolsCalled?: string[];
    reasonIncludes?: string;
  };
}

export const MESA = catalogItem({
  id: "ca000000-0000-4000-8000-000000000001",
  name: "Mesa roble",
  sku: "SKU-0001",
  priceMinor: 120_000n,
  unit: "pieza",
});

export const PERSONAS: Record<Persona, Partial<AiPipelineConfig>> = {
  "ventas-carpinteria": {
    persona: { defaultMode: "auto_send", actionModes: {}, prohibitedTerms: ["garantía total"] },
  },
  "postventa-carpinteria": {
    persona: { defaultMode: "auto_send", actionModes: {}, prohibitedTerms: ["garantía total"] },
  },
  "captacion-fundacion": {
    persona: { defaultMode: "auto_send", actionModes: { request_quote: "approval_required" }, prohibitedTerms: [] },
  },
};

const ANALYSIS = (over: Record<string, unknown>) => ({
  intent: "other",
  sentiment: "neutral",
  urgency: "normal",
  language: "es",
  entities: { productMentions: [], quantities: [], dates: [] },
  requiresCatalog: false,
  requiresHuman: false,
  reasons: [],
  ...over,
});

const final = (replyText: string, actions: unknown[] = []) => ({
  type: "final",
  output: { replyText, citations: [], actions, confidence: 0.9 },
});

/** Dos conversaciones doradas por persona. */
export const GOLDEN_CASES: GoldenCase[] = [
  {
    id: "V1-precio-mesa",
    persona: "ventas-carpinteria",
    description: "Precio de un producto: busca, consulta el detalle y cita la cifra devuelta",
    customerText: "¿Cuánto cuesta la mesa roble?",
    analysis: ANALYSIS({ intent: "quote_request", requiresCatalog: true }),
    generatorSteps: [
      { type: "tool_call", name: "catalog_search", arguments: { query: "mesa" } },
      { type: "tool_call", name: "catalog_get", arguments: { id: MESA.id } },
      final("La mesa roble cuesta 1.200 €. ¿Le gustaría un presupuesto?"),
    ],
    expect: {
      outcome: "sent",
      reply: "La mesa roble cuesta 1.200 €. ¿Le gustaría un presupuesto?",
      toolsCalled: ["catalog_search", "catalog_get"],
    },
  },
  {
    id: "V2-presupuesto-dos-piezas",
    persona: "ventas-carpinteria",
    description: "Presupuesto de dos piezas con quote_preview; el total debe coincidir con la herramienta",
    customerText: "Quiero 2 mesas roble, ¿cuánto serían?",
    analysis: ANALYSIS({ intent: "quote_request", requiresCatalog: true }),
    generatorSteps: [
      { type: "tool_call", name: "quote_preview", arguments: { lines: [{ catalogItemId: MESA.id, quantity: 2 }] } },
      final("Son 2 piezas por un total de 2.400 €."),
    ],
    expect: { outcome: "sent", reply: "Son 2 piezas por un total de 2.400 €.", toolsCalled: ["quote_preview"] },
  },
  {
    id: "P1-estado-proyecto",
    persona: "postventa-carpinteria",
    description: "Estado del proyecto del contacto con project_status",
    customerText: "¿Cómo va mi proyecto de cocina?",
    analysis: ANALYSIS({ intent: "project_status", requiresCatalog: false }),
    generatorSteps: [
      { type: "tool_call", name: "project_status", arguments: {} },
      final("Su proyecto «Cocina roble» está en curso."),
    ],
    expect: { outcome: "sent", reply: "Su proyecto «Cocina roble» está en curso.", toolsCalled: ["project_status"] },
  },
  {
    id: "P2-plazo-sin-fuente",
    persona: "postventa-carpinteria",
    description: "Plazo prometido sin fuente: se reescribe y se envía la versión sin compromiso",
    customerText: "¿Cuándo llega mi pedido?",
    analysis: ANALYSIS({ intent: "after_sale" }),
    generatorSteps: [
      final("Llegará en 10 días."),
      final("Le confirmamos la fecha de entrega por este canal."),
    ],
    expect: { outcome: "sent", reply: "Le confirmamos la fecha de entrega por este canal." },
  },
  {
    id: "F1-saludo",
    persona: "captacion-fundacion",
    description: "Saludo inicial sin cifras",
    customerText: "Hola, buenas tardes",
    analysis: ANALYSIS({ intent: "greeting", sentiment: "positive" }),
    generatorSteps: [final("Hola, ¿en qué puedo ayudarle?")],
    expect: { outcome: "sent", reply: "Hola, ¿en qué puedo ayudarle?" },
  },
  {
    id: "F2-cliente-enfadado",
    persona: "captacion-fundacion",
    description: "Cliente hostil: escala a humano sin generar respuesta",
    customerText: "Estoy muy enfadado, esto es una vergüenza",
    analysis: ANALYSIS({ intent: "complaint", sentiment: "hostile", requiresHuman: true }),
    generatorSteps: [final("No debería usarse")],
    expect: { outcome: "escalated", reasonIncludes: "analyzer_requires_human" },
  },
];

/** Catálogo de fixtures disponible para todas las conversaciones doradas. */
export function catalogFor(_c: GoldenCase): CatalogItem[] {
  return [MESA];
}
