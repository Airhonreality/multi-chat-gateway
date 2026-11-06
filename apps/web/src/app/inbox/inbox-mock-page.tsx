"use client";

import { useEffect, useRef, useState } from "react";
import { ThreeColumnInbox } from "@/components/inbox";
import type {
  Automode,
  ContactContext,
  ConversationItem,
  DraftStatus,
  InboxStatus,
  MessageItem,
} from "@/components/inbox/three-column-inbox";
import { strings } from "@/lib/strings";

/**
 * Escenarios de la bandeja. Los de datos (inbox-vacia, envio-fallido, envio-desconocido,
 * conflicto-automode) son los nombres de MOCK_SCENARIOS en packages/mock. Los ui-* son solo
 * de interfaz (carga, error, desconexión, volumen). ia-escribiendo añade un paso de la IA en curso.
 * TODO(E3→E5): los datos de esta página son fixtures locales; cuando la bandeja consuma el
 * contenedor de packages/mock, usar parseMockScenario de @agency/mock en lugar de SCENARIOS.
 */
const SCENARIOS = [
  "camino-feliz",
  "inbox-vacia",
  "envio-fallido",
  "envio-desconocido",
  "conflicto-automode",
  "ia-escribiendo",
  "ui-cargando",
  "ui-error",
  "ui-desconectado",
  "ui-volumen",
] as const;
export type InboxScenario = (typeof SCENARIOS)[number];

const VOLUME_CONVERSATIONS = 500;
const SEND_DELAY_MS = 400;
const LOADING_DELAY_MS = 800;

function parseScenario(raw: string | null | undefined): InboxScenario {
  return (SCENARIOS as readonly string[]).includes(raw ?? "") ? (raw as InboxScenario) : "camino-feliz";
}

function nowLabel(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function segmentLabel(segment: string): string {
  switch (segment) {
    case "lead":
      return strings.inbox.leads;
    case "in_progress":
      return strings.inbox.inProgress;
    case "after_sale":
      return strings.inbox.afterSale;
    case "supplier":
      return strings.inbox.suppliers;
    default:
      return strings.inbox.other;
  }
}

const BASE_CONVERSATIONS: ConversationItem[] = [
  {
    id: "conv-001",
    contactName: "Lucía Martínez",
    contactSegment: "lead",
    preview: "Sí, por favor envíeme el presupuesto",
    time: "10:30",
    unreadCount: 1,
    automode: "AI_ON",
    status: "open",
    windowStatus: "open",
  },
  {
    id: "conv-002",
    contactName: "Carlos Ruiz",
    contactSegment: "in_progress",
    preview: "Hola Carlos, ¿puede enviarme fotos del daño?",
    time: "14:02",
    unreadCount: 2,
    automode: "HUMAN",
    status: "open",
    windowStatus: "open",
  },
  {
    id: "conv-003",
    contactName: "Miguel Torres",
    contactSegment: "lead",
    preview: "Necesito saber el estado de mi proyecto",
    time: "09:00",
    unreadCount: 1,
    automode: "AI_ON",
    status: "open",
    windowStatus: "open",
  },
  {
    id: "conv-004",
    contactName: "Elena Gómez",
    contactSegment: "after_sale",
    preview: "Hola, ¿tienen madera de pino?",
    time: "10:00",
    unreadCount: 0,
    automode: "AI_ON",
    status: "open",
    windowStatus: "closed",
  },
];

const BASE_MESSAGES: Record<string, MessageItem[]> = {
  "conv-001": [
    { id: "msg-001", author: "contact", text: "Hola, ¿cuánto cuesta una mesa de roble?", time: "10:00" },
    {
      id: "msg-002",
      author: "ai",
      text: "El precio de la mesa de roble es 450 EUR. ¿Le gustaría un presupuesto?",
      time: "10:05",
      status: "sent",
    },
    { id: "msg-003", author: "contact", text: "Sí, por favor envíeme el presupuesto", time: "10:30" },
  ],
  "conv-002": [
    { id: "msg-004", author: "contact", text: "Estoy muy enojado, el mueble llegó dañado", time: "11:00" },
    {
      id: "msg-005",
      author: "ai",
      text: "Lamento mucho el inconveniente. Le transfiero con un agente humano.",
      time: "11:05",
      status: "sent",
    },
    {
      id: "msg-006",
      author: "human",
      text: "Hola Carlos, ¿puede enviarme fotos del daño?",
      time: "14:00",
      status: "read",
    },
  ],
  "conv-003": [
    { id: "msg-007", author: "contact", text: "Necesito saber el estado de mi proyecto", time: "09:00" },
    {
      id: "msg-009",
      author: "ai",
      text: "Su proyecto está en fase de acabado. ¿Le envío el calendario de entrega?",
      time: "09:05",
      draftStatus: "pending",
    },
  ],
  "conv-004": [{ id: "msg-008", author: "contact", text: "Hola, ¿tienen madera de pino?", time: "10:00" }],
};

const BASE_CONTACTS: Record<string, ContactContext> = {
  "conv-001": {
    id: "c0000001",
    name: "Lucía Martínez",
    phone: "+34600000001",
    email: "lucia@example.com",
    segment: segmentLabel("lead"),
    stage: "Lead",
    project: null,
    tags: ["lead", "muebles"],
    notes: null,
  },
  "conv-002": {
    id: "c0000002",
    name: "Carlos Ruiz",
    phone: "+34600000002",
    email: null,
    segment: segmentLabel("in_progress"),
    stage: "En curso",
    project: "Reparación de mueble",
    tags: ["postventa"],
    notes: "Mueble llegó dañado. Pendiente de fotos.",
  },
  "conv-003": {
    id: "c0000003",
    name: "Miguel Torres",
    phone: "+34600000003",
    email: "miguel@example.com",
    segment: segmentLabel("lead"),
    stage: "Presupuesto",
    project: "Cocina a medida",
    tags: ["lead"],
    notes: null,
  },
  "conv-004": {
    id: "c0000004",
    name: "Elena Gómez",
    phone: null,
    email: null,
    segment: segmentLabel("after_sale"),
    stage: null,
    project: null,
    tags: [],
    notes: null,
  },
};

const FIRST_NAMES = ["Ana", "Luis", "Marta", "Pablo", "Sofía", "Javier", "Lucía", "Diego"];
const LAST_NAMES = ["García", "López", "Sánchez", "Ruiz", "Fernández", "Gómez", "Torres", "Díaz"];

function buildVolume(): { conversations: ConversationItem[]; messages: Record<string, MessageItem[]> } {
  const conversations: ConversationItem[] = [];
  const messages: Record<string, MessageItem[]> = {};
  for (let i = 0; i < VOLUME_CONVERSATIONS; i++) {
    const id = `vol-${String(i).padStart(4, "0")}`;
    const name = `${FIRST_NAMES[i % FIRST_NAMES.length]} ${LAST_NAMES[(i * 7) % LAST_NAMES.length]} ${i + 1}`;
    conversations.push({
      id,
      contactName: name,
      contactSegment: "lead",
      preview: `Mensaje de prueba ${i + 1}`,
      time: "08:00",
      unreadCount: i % 5 === 0 ? 1 : 0,
      automode: i % 2 === 0 ? "AI_ON" : "HUMAN",
      status: "open",
      windowStatus: "open",
    });
    messages[id] = [{ id: `${id}-m1`, author: "contact", text: `Mensaje de prueba ${i + 1}`, time: "08:00" }];
  }
  return { conversations, messages };
}

interface InboxScreenProps {
  scenario: InboxScenario;
}

/** Estado completo de la bandeja. Se monta de nuevo (key) al cambiar de escenario. */
function buildInitial(scenario: InboxScenario): {
  conversations: ConversationItem[];
  messages: Record<string, MessageItem[]>;
} {
  if (scenario === "inbox-vacia") return { conversations: [], messages: {} };
  if (scenario === "ui-volumen") return buildVolume();
  const conversations = BASE_CONVERSATIONS.map((c) =>
    scenario === "conflicto-automode" && c.id === "conv-001" ? { ...c, automodeConflict: true } : { ...c },
  );
  const messages = JSON.parse(JSON.stringify(BASE_MESSAGES)) as Record<string, MessageItem[]>;
  if (scenario === "ia-escribiendo") {
    messages["conv-001"].push({ id: "msg-ai-step", author: "ai", text: "", time: "10:31", aiStep: "generator" });
  }
  return { conversations, messages };
}

function InboxScreen({ scenario }: InboxScreenProps) {
  const [initial] = useState(() => buildInitial(scenario));
  const [conversations, setConversations] = useState<ConversationItem[]>(initial.conversations);
  const [messagesByConv, setMessagesByConv] = useState<Record<string, MessageItem[]>>(initial.messages);
  const [activeId, setActiveId] = useState<string | null>(() => initial.conversations[0]?.id ?? null);
  const [status, setStatus] = useState<InboxStatus>(() => {
    if (scenario === "ui-cargando") return "loading";
    if (scenario === "ui-error") return "error";
    if (scenario === "ui-desconectado") return "disconnected";
    return "idle";
  });
  const sendAttempts = useRef<Record<string, number>>({});
  const messageCounter = useRef(0);

  // La carga simulada termina a los LOADING_DELAY_MS; "Reintentar" repite la carga.
  useEffect(() => {
    if (status !== "loading") return;
    const timer = setTimeout(() => setStatus("idle"), LOADING_DELAY_MS);
    return () => clearTimeout(timer);
  }, [status]);

  const activeMessages = activeId ? (messagesByConv[activeId] ?? []) : [];
  const contact = activeId ? (BASE_CONTACTS[activeId] ?? null) : null;

  const patchMessage = (convId: string, messageId: string, patch: Partial<MessageItem>) => {
    setMessagesByConv((prev) => ({
      ...prev,
      [convId]: (prev[convId] ?? []).map((m) => (m.id === messageId ? { ...m, ...patch } : m)),
    }));
  };

  /** Resultado del envío según escenario e intento. El reintento siempre llega a "enviado". */
  const outcomeFor = (messageAttempt: number): "sent" | "failed" | "unknown" => {
    if (messageAttempt > 1) return "sent";
    if (scenario === "envio-fallido") return "failed";
    if (scenario === "envio-desconocido") return "unknown";
    return "sent";
  };

  const runAttempt = (convId: string, messageId: string) => {
    const attempt = (sendAttempts.current[messageId] ?? 0) + 1;
    sendAttempts.current[messageId] = attempt;
    patchMessage(convId, messageId, { status: "sending" });
    setTimeout(() => patchMessage(convId, messageId, { status: outcomeFor(attempt) }), SEND_DELAY_MS);
  };

  const handleSendMessage = (text: string) => {
    if (!activeId) return;
    messageCounter.current += 1;
    const id = `local-${messageCounter.current}`;
    const convId = activeId;
    setMessagesByConv((prev) => ({
      ...prev,
      [convId]: [...(prev[convId] ?? []), { id, author: "human", text, time: nowLabel() }],
    }));
    setConversations((prev) =>
      prev.map((c) => (c.id === convId ? { ...c, preview: text, time: nowLabel() } : c)),
    );
    runAttempt(convId, id);
  };

  const handleRetryMessage = (messageId: string) => {
    if (!activeId) return;
    runAttempt(activeId, messageId);
  };

  const handleDraftDecision = (messageId: string, decision: "approve" | "reject") => {
    if (!activeId) return;
    const draftStatus: DraftStatus = decision === "approve" ? "approved" : "rejected";
    patchMessage(activeId, messageId, {
      draftStatus,
      ...(decision === "approve" ? { status: "sent" as const } : {}),
    });
  };

  const handleToggleAutomode = (id: string, automode: Automode) => {
    setConversations((prev) => prev.map((c) => (c.id === id ? { ...c, automode } : c)));
  };

  const handleAssign = (id: string) => {
    setConversations((prev) => prev.map((c) => (c.id === id ? { ...c, assignedToMe: !c.assignedToMe } : c)));
  };

  const handleDismissConflict = (id: string) => {
    setConversations((prev) => prev.map((c) => (c.id === id ? { ...c, automodeConflict: false } : c)));
  };

  const handleSelect = (id: string) => {
    setActiveId(id);
    setConversations((prev) => prev.map((c) => (c.id === id ? { ...c, unreadCount: 0 } : c)));
  };

  return (
    <ThreeColumnInbox
      conversations={conversations}
      activeConversationId={activeId}
      messages={activeMessages}
      contact={contact}
      onSelectConversation={handleSelect}
      onSendMessage={handleSendMessage}
      onRetryMessage={handleRetryMessage}
      onDraftDecision={handleDraftDecision}
      onToggleAutomode={handleToggleAutomode}
      onAssign={handleAssign}
      onDismissConflict={handleDismissConflict}
      onReload={() => setStatus("loading")}
      status={status}
    />
  );
}

export function InboxMockPage({ scenario }: { scenario: string }) {
  const resolved = parseScenario(scenario);
  return <InboxScreen key={resolved} scenario={resolved} />;
}
