import { MockContainer, ORG_FUNDACION } from "@agency/mock";
import { CONTACTS, CATALOG, ORG_CARPINTERIA, CHANNELS, PIPELINE_STAGES, PROJECTS } from "@agency/mock";
import { Conversation, Message, Contact } from "@agency/core";

/**
 * Crea una instancia del contenedor mock con datos semillados deterministas.
 * Se usa en E3 (UI sobre mock). En E5 se reemplaza por repositorios reales de PGlite.
 */
export function createMockData() {
  const container = new MockContainer();

  // Semillar contactos
  CONTACTS.forEach((c: Contact) => container.contacts.upsert(c));

  // Semillar catálogo
  CATALOG.forEach((item: any) => container.catalog.upsert(item));

  // Semillar proyectos y etapas
  PROJECTS.forEach((p: any) => container.projects.save(p));
  PIPELINE_STAGES.forEach((s: any) => container.pipelineStages.listByOrganization(ORG_CARPINTERIA.id));

  // Crear conversaciones de ejemplo
  const conversations: Conversation[] = [];

  // Conversación 1: lead con pregunta de precio
  const conv1: Conversation = {
    id: "conv-001",
    organizationId: ORG_CARPINTERIA.id,
    channelId: CHANNELS[0].id,
    contactId: CONTACTS[0].id, // Lucía Martínez
    identityId: "identity-001",
    automode: "AI_ON",
    automodeReason: null,
    version: 1,
    lastSeq: 3,
    lastMessageAt: new Date("2024-01-15T10:30:00Z"),
    lastInboundAt: new Date("2024-01-15T10:30:00Z"),
    assigneeMembershipId: null,
    status: "open",
    unreadCount: 1,
    createdAt: new Date("2024-01-15T09:00:00Z"),
    updatedAt: new Date("2024-01-15T10:30:00Z"),
  };

  // Conversación 2: cliente enojado
  const conv2: Conversation = {
    id: "conv-002",
    organizationId: ORG_CARPINTERIA.id,
    channelId: CHANNELS[0].id,
    contactId: CONTACTS[1].id, // Carlos Ruiz
    identityId: "identity-002",
    automode: "HUMAN",
    automodeReason: "escalation",
    version: 2,
    lastSeq: 5,
    lastMessageAt: new Date("2024-01-20T14:00:00Z"),
    lastInboundAt: new Date("2024-01-20T13:45:00Z"),
    assigneeMembershipId: null,
    status: "open",
    unreadCount: 2,
    createdAt: new Date("2024-01-18T11:00:00Z"),
    updatedAt: new Date("2024-01-20T14:00:00Z"),
  };

  // Conversación 3: borrador pendiente de IA
  const conv3: Conversation = {
    id: "conv-003",
    organizationId: ORG_FUNDACION.id,
    channelId: CHANNELS[1].id,
    contactId: CONTACTS[8].id, // Miguel Torres
    identityId: "identity-003",
    automode: "AI_ON",
    automodeReason: null,
    version: 1,
    lastSeq: 2,
    lastMessageAt: new Date("2024-01-22T09:00:00Z"),
    lastInboundAt: new Date("2024-01-22T09:00:00Z"),
    assigneeMembershipId: null,
    status: "open",
    unreadCount: 1,
    createdAt: new Date("2024-01-22T08:00:00Z"),
    updatedAt: new Date("2024-01-22T09:00:00Z"),
  };

  // Conversación 4: ventana cerrada
  const conv4: Conversation = {
    id: "conv-004",
    organizationId: ORG_CARPINTERIA.id,
    channelId: CHANNELS[0].id,
    contactId: CONTACTS[2].id, // Elena Gómez
    identityId: "identity-004",
    automode: "AI_ON",
    automodeReason: null,
    version: 1,
    lastSeq: 1,
    lastMessageAt: new Date("2024-01-05T10:00:00Z"),
    lastInboundAt: new Date("2024-01-05T10:00:00Z"),
    assigneeMembershipId: null,
    status: "open",
    unreadCount: 0,
    createdAt: new Date("2024-01-05T09:00:00Z"),
    updatedAt: new Date("2024-01-05T10:00:00Z"),
  };

  conversations.push(conv1, conv2, conv3, conv4);

  // Guardar conversaciones
  conversations.forEach((c) => container.conversations.save(c));

  // Crear mensajes de ejemplo
  const messages: Message[] = [
    // Conv 1 - Lucía pregunta precio
    {
      id: "msg-001",
      organizationId: ORG_CARPINTERIA.id,
      conversationId: "conv-001",
      seq: 1,
      direction: "inbound",
      authorType: "contact",
      authorMembershipId: null,
      aiRunId: null,
      contentType: "text",
      body: "Hola, ¿cuánto cuesta una mesa de roble?",
      content: { type: "text", text: "Hola, ¿cuánto cuesta una mesa de roble?" },
      status: "received",
      providerMessageId: "prov-001",
      clientRef: "msg-001",
      error: null,
      sentAt: null,
      deliveredAt: null,
      readAt: null,
      createdAt: new Date("2024-01-15T10:00:00Z"),
    },
    {
      id: "msg-002",
      organizationId: ORG_CARPINTERIA.id,
      conversationId: "conv-001",
      seq: 2,
      direction: "outbound",
      authorType: "ai",
      authorMembershipId: null,
      aiRunId: "run-001",
      contentType: "text",
      body: "El precio de la mesa de roble es 450 EUR. ¿Le gustaría un presupuesto?",
      content: { type: "text", text: "El precio de la mesa de roble es 450 EUR. ¿Le gustaría un presupuesto?" },
      status: "sent",
      providerMessageId: "prov-002",
      clientRef: "msg-002",
      error: null,
      sentAt: new Date("2024-01-15T10:05:00Z"),
      deliveredAt: new Date("2024-01-15T10:06:00Z"),
      readAt: null,
      createdAt: new Date("2024-01-15T10:05:00Z"),
    },
    {
      id: "msg-003",
      organizationId: ORG_CARPINTERIA.id,
      conversationId: "conv-001",
      seq: 3,
      direction: "inbound",
      authorType: "contact",
      authorMembershipId: null,
      aiRunId: null,
      contentType: "text",
      body: "Sí, por favor envíeme el presupuesto",
      content: { type: "text", text: "Sí, por favor envíeme el presupuesto" },
      status: "received",
      providerMessageId: "prov-003",
      clientRef: "msg-003",
      error: null,
      sentAt: null,
      deliveredAt: null,
      readAt: null,
      createdAt: new Date("2024-01-15T10:30:00Z"),
    },
    // Conv 2 - Carlos enojado
    {
      id: "msg-004",
      organizationId: ORG_CARPINTERIA.id,
      conversationId: "conv-002",
      seq: 1,
      direction: "inbound",
      authorType: "contact",
      authorMembershipId: null,
      aiRunId: null,
      contentType: "text",
      body: "Estoy muy enojado, el mueble llegó dañado",
      content: { type: "text", text: "Estoy muy enojado, el mueble llegó dañado" },
      status: "received",
      providerMessageId: "prov-004",
      clientRef: "msg-004",
      error: null,
      sentAt: null,
      deliveredAt: null,
      readAt: null,
      createdAt: new Date("2024-01-18T11:00:00Z"),
    },
    {
      id: "msg-005",
      organizationId: ORG_CARPINTERIA.id,
      conversationId: "conv-002",
      seq: 2,
      direction: "outbound",
      authorType: "ai",
      authorMembershipId: null,
      aiRunId: "run-002",
      contentType: "text",
      body: "Lamento mucho el inconveniente. Le transfiero con un agente humano.",
      content: { type: "text", text: "Lamento mucho el inconveniente. Le transfiero con un agente humano." },
      status: "sent",
      providerMessageId: "prov-005",
      clientRef: "msg-005",
      error: null,
      sentAt: new Date("2024-01-18T11:05:00Z"),
      deliveredAt: null,
      readAt: null,
      createdAt: new Date("2024-01-18T11:05:00Z"),
    },
    {
      id: "msg-006",
      organizationId: ORG_CARPINTERIA.id,
      conversationId: "conv-002",
      seq: 3,
      direction: "outbound",
      authorType: "human",
      authorMembershipId: "member-001",
      aiRunId: null,
      contentType: "text",
      body: "Hola Carlos, ¿puede enviarme fotos del daño?",
      content: { type: "text", text: "Hola Carlos, ¿puede enviarme fotos del daño?" },
      status: "read",
      providerMessageId: "prov-006",
      clientRef: "msg-006",
      error: null,
      sentAt: new Date("2024-01-20T14:00:00Z"),
      deliveredAt: new Date("2024-01-20T14:01:00Z"),
      readAt: new Date("2024-01-20T14:02:00Z"),
      createdAt: new Date("2024-01-20T14:00:00Z"),
    },
    // Conv 3 - borrador IA
    {
      id: "msg-007",
      organizationId: ORG_FUNDACION.id,
      conversationId: "conv-003",
      seq: 1,
      direction: "inbound",
      authorType: "contact",
      authorMembershipId: null,
      aiRunId: null,
      contentType: "text",
      body: "Necesito saber el estado de mi proyecto",
      content: { type: "text", text: "Necesito saber el estado de mi proyecto" },
      status: "received",
      providerMessageId: "prov-007",
      clientRef: "msg-007",
      error: null,
      sentAt: null,
      deliveredAt: null,
      readAt: null,
      createdAt: new Date("2024-01-22T09:00:00Z"),
    },
    // Conv 4 - ventana cerrada
    {
      id: "msg-008",
      organizationId: ORG_CARPINTERIA.id,
      conversationId: "conv-004",
      seq: 1,
      direction: "inbound",
      authorType: "contact",
      authorMembershipId: null,
      aiRunId: null,
      contentType: "text",
      body: "Hola, ¿tienen madera de pino?",
      content: { type: "text", text: "Hola, ¿tienen madera de pino?" },
      status: "received",
      providerMessageId: "prov-008",
      clientRef: "msg-008",
      error: null,
      sentAt: null,
      deliveredAt: null,
      readAt: null,
      createdAt: new Date("2024-01-05T10:00:00Z"),
    },
  ];

  messages.forEach((m) => container.messages.save(m));

  return { container, conversations, messages };
}
