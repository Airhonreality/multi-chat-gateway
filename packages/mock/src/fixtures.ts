import type {
  CatalogItem,
  Contact,
  Conversation,
  Message,
  PipelineStage,
  Project,
} from "@agency/core";
import type {
  ChannelProvider,
  ContactSegment,
  ProjectKind,
  ProjectStatus,
} from "@agency/contracts";

// Tipos de fixture

export interface OrgFixture {
  id: string;
  name: string;
  timezone: string;
  settings: Record<string, unknown>;
}

export interface ChannelFixture {
  id: string;
  organizationId: string;
  provider: ChannelProvider;
  displayName: string;
  externalAccountId: string;
  status: string;
  capabilities: unknown;
}

export interface ContactFixture extends Contact {
  segment: ContactSegment;
}

export interface ConversationFixture extends Conversation {
  contactName: string;
  channelDisplayName: string;
}

export interface MessageFixture extends Message {
  contactName: string;
}

export interface ProjectFixture extends Project {
  kind: ProjectKind;
  status: ProjectStatus;
}

export interface PipelineStageFixture extends PipelineStage {
  kind: PipelineStage["kind"];
}

// Organizaciones

export const ORG_CARPINTERIA: OrgFixture = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Carpintería Robles",
  timezone: "Europe/Madrid",
  settings: { locale: "es", currency: "EUR" },
};

export const ORG_FUNDACION: OrgFixture = {
  id: "22222222-2222-4222-8222-222222222222",
  name: "Fundación Álamo",
  timezone: "Europe/Madrid",
  settings: { locale: "es", currency: "EUR" },
};

export const ORGS: OrgFixture[] = [ORG_CARPINTERIA, ORG_FUNDACION];

export function orgId(name: string): string {
  return name === "Carpintería Robles" ? ORG_CARPINTERIA.id : ORG_FUNDACION.id;
}

// Contactos (25)

const baseContacts: Omit<ContactFixture, "createdAt" | "updatedAt">[] = [
  {
    id: "c0000001-0001-4001-8001-c00000000001",
    organizationId: ORG_CARPINTERIA.id,
    displayName: "Lucía Martínez",
    phoneE164: "+34600000001",
    email: "lucia@example.com",
    tags: ["lead", "muebles"],
    stageId: "s0000001-0001-4001-8001-s00000000001",
    projectId: null as string | null,
    segment: "lead",
    notesPinned: null,
  },
  {
    id: "c0000002-0002-4002-8002-c00000000002",
    organizationId: ORG_CARPINTERIA.id,
    displayName: "Carlos Ruiz",
    phoneE164: "+34600000002",
    email: "carlos@example.com",
    tags: ["in_progress"],
    stageId: "s0000002-0002-4002-8002-s00000000002",
    projectId: "p0000001-0001-4001-8001-p00000000001",
    segment: "in_progress",
    notesPinned: "Presupuesto de cocina enviado",
  },
  {
    id: "c0000003-0003-4003-8003-c00000000003",
    organizationId: ORG_CARPINTERIA.id,
    displayName: "Elena Gómez",
    phoneE164: "+34600000003",
    email: "elena@example.com",
    tags: ["after_sale"],
    stageId: "s0000004-0004-4004-8004-s00000000004",
    projectId: "p0000002-0002-4002-8002-p00000000002",
    segment: "after_sale",
    notesPinned: null,
  },
  {
    id: "c0000004-0004-4004-8004-c00000000004",
    organizationId: ORG_CARPINTERIA.id,
    displayName: "Marina López",
    phoneE164: "+34600000004",
    email: "marina@example.com",
    tags: ["supplier"],
    stageId: null as string | null,
    projectId: null as string | null,
    segment: "supplier",
    notesPinned: "Madera de roble",
  },
  {
    id: "c0000005-0005-4005-8005-c00000000005",
    organizationId: ORG_CARPINTERIA.id,
    displayName: "José Sánchez",
    phoneE164: "+34600000005",
    email: "jose@example.com",
    tags: ["other"],
    stageId: null as string | null,
    projectId: null as string | null,
    segment: "other",
    notesPinned: null,
  },
  {
    id: "c0000006-0006-4006-8006-c00000000006",
    organizationId: ORG_CARPINTERIA.id,
    displayName: "Raquel Fernández",
    phoneE164: "+34600000006",
    email: "raquel@example.com",
    tags: ["lead"],
    stageId: "s0000001-0001-4001-8001-s00000000001",
    projectId: null as string | null,
    segment: "lead",
    notesPinned: null,
  },
  {
    id: "c0000007-0007-4007-8007-c00000000007",
    organizationId: ORG_CARPINTERIA.id,
    displayName: "Pablo Díez",
    phoneE164: "+34600000007",
    email: "pablo@example.com",
    tags: ["in_progress"],
    stageId: "s0000003-0003-4003-8003-s00000000003",
    projectId: "p0000003-0003-4003-8003-p00000000003",
    segment: "in_progress",
    notesPinned: null,
  },
  {
    id: "c0000008-0008-4008-8008-c00000000008",
    organizationId: ORG_FUNDACION.id,
    displayName: "Sofía Morales",
    phoneE164: "+34600000008",
    email: "sofia@example.com",
    tags: ["after_sale"],
    stageId: "s0000004-0004-4004-8004-s00000000004",
    projectId: null as string | null,
    segment: "after_sale",
    notesPinned: null,
  },
  {
    id: "c0000009-0009-4009-8009-c00000000009",
    organizationId: ORG_FUNDACION.id,
    displayName: "Miguel Torres",
    phoneE164: "+34600000009",
    email: "miguel@example.com",
    tags: ["lead"],
    stageId: null as string | null,
    projectId: null as string | null,
    segment: "lead",
    notesPinned: null,
  },
  {
    id: "c0000010-0010-4010-8010-c00000000010",
    organizationId: ORG_FUNDACION.id,
    displayName: "Carmen Vega",
    phoneE164: "+34600000010",
    email: "carmen@example.com",
    tags: ["in_progress"],
    stageId: "s0000002-0002-4002-8002-s00000000002",
    projectId: null as string | null,
    segment: "in_progress",
    notesPinned: null,
  },
];

export const CONTACTS: ContactFixture[] = baseContacts.map((c, i) => ({
  ...c,
  createdAt: new Date(`2024-01-${String(i + 10).padStart(2, "0")}T09:00:00Z`),
  updatedAt: new Date(`2024-01-${String(i + 10).padStart(2, "0")}T09:00:00Z`),
}));

const segments: ContactSegment[] = ["lead", "in_progress", "after_sale", "supplier", "other"];
for (let i = 11; i <= 25; i++) {
  const org = i % 2 === 1 ? ORG_CARPINTERIA : ORG_FUNDACION;
  CONTACTS.push({
    id: `c${String(i).padStart(8, "0")}-00${i}-40${i}-80${i}-c000000000${i}`,
    organizationId: org.id,
    displayName: `Contacto ${i}`,
    phoneE164: `+346000000${i}`,
    email: `contacto${i}@example.com`,
    tags: [],
    stageId: null as string | null,
    projectId: null as string | null,
    segment: segments[(i - 1) % segments.length] as ContactSegment,
    notesPinned: null,
    createdAt: new Date(`2024-01-${String((i - 1) % 28 + 1).padStart(2, "0")}T09:00:00Z`),
    updatedAt: new Date(`2024-01-${String((i - 1) % 28 + 1).padStart(2, "0")}T09:00:00Z`),
  });
}

// Catalogo (~100 productos)

export const CATALOG: CatalogItem[] = [];
const categories = ["Muebles", "Cocinas", "Baños", "Puertas", "Tarimas", "Accesorios"];
const units = ["pieza", "m2", "ml", "kit", "hora"];

for (let i = 1; i <= 100; i++) {
  const cat = categories[(i - 1) % categories.length]!;
  const priceMinor = BigInt(500 + (i * 37) % 49500);
  CATALOG.push({
    id: `cat-${String(i).padStart(4, "0")}-0000-4000-8000-000000000000`,
    organizationId: ORG_CARPINTERIA.id,
    dataSourceId: null,
    externalId: `EXT-${String(i).padStart(4, "0")}`,
    sku: `SKU-${String(i).padStart(4, "0")}`,
    name: `${cat} ${i}`,
    description: `Descripcion del producto ${i} de ${cat}`,
    category: cat,
    unit: units[(i - 1) % units.length]!,
    priceMinor,
    currency: "EUR",
    attributes: {},
    status: "active",
    sourceUpdatedAt: new Date("2024-01-01T00:00:00Z"),
    contentHash: `hash-${i}`,
    updatedAt: new Date("2024-01-01T00:00:00Z"),
  });
}

// Proyectos y etapas del pipeline

export const PIPELINE_STAGES: PipelineStageFixture[] = [
  {
    id: "s0000001-0001-4001-8001-s00000000001",
    organizationId: ORG_CARPINTERIA.id,
    name: "Lead",
    position: 1,
    kind: "lead",
  },
  {
    id: "s0000002-0002-4002-8002-s00000000002",
    organizationId: ORG_CARPINTERIA.id,
    name: "Presupuesto",
    position: 2,
    kind: "quote",
  },
  {
    id: "s0000003-0003-4003-8003-s00000000003",
    organizationId: ORG_CARPINTERIA.id,
    name: "En produccion",
    position: 3,
    kind: "in_production",
  },
  {
    id: "s0000004-0004-4004-8004-s00000000004",
    organizationId: ORG_CARPINTERIA.id,
    name: "Entregado",
    position: 4,
    kind: "delivered",
  },
];

export const PROJECTS: ProjectFixture[] = [
  {
    id: "p0000001-0001-4001-8001-p00000000001",
    organizationId: ORG_CARPINTERIA.id,
    name: "Cocina roble casa Lopez",
    kind: "carpinteria",
    status: "active",
    metadata: {},
    createdAt: new Date("2024-01-15T00:00:00Z"),
    updatedAt: new Date("2024-01-15T00:00:00Z"),
  },
  {
    id: "p0000002-0002-4002-8002-p00000000002",
    organizationId: ORG_CARPINTERIA.id,
    name: "Puertas chalet Garcia",
    kind: "carpinteria",
    status: "active",
    metadata: {},
    createdAt: new Date("2024-01-16T00:00:00Z"),
    updatedAt: new Date("2024-01-16T00:00:00Z"),
  },
  {
    id: "p0000003-0003-4003-8003-p00000000003",
    organizationId: ORG_CARPINTERIA.id,
    name: "Tarima salon Perez",
    kind: "carpinteria",
    status: "planned",
    metadata: {},
    createdAt: new Date("2024-01-20T00:00:00Z"),
    updatedAt: new Date("2024-01-20T00:00:00Z"),
  },
];

// Canales

export const CHANNELS: ChannelFixture[] = [
  {
    id: "11111111-1111-4111-8111-111111111111",
    organizationId: ORG_CARPINTERIA.id,
    provider: "cloud-api",
    displayName: "WhatsApp Carpinteria",
    externalAccountId: "1234567890",
    status: "active",
    capabilities: {
      maxTextLength: 4096,
      supportsTemplates: true,
      customerWindowHours: 24,
      supportsMedia: ["image", "document"],
      supportsTyping: true,
      supportsReadReceipts: true,
      deliveryGuarantee: "webhook-status",
      idempotentSend: false,
    },
  },
  {
    id: "22222222-2222-4222-8222-222222222222",
    organizationId: ORG_FUNDACION.id,
    provider: "simulated",
    displayName: "WhatsApp Fundacion",
    externalAccountId: "0987654321",
    status: "active",
    capabilities: {
      maxTextLength: 4096,
      supportsTemplates: false,
      customerWindowHours: null,
      supportsMedia: ["image"],
      supportsTyping: true,
      supportsReadReceipts: true,
      deliveryGuarantee: "provider-ack",
      idempotentSend: true,
    },
  },
];
