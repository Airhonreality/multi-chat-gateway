"use client";

import { useState } from "react";
import { ThreeColumnInbox } from "@/components/inbox";
import type {
  ConversationItem,
  MessageItem,
  ContactContext,
} from "@/components/inbox/three-column-inbox";

const MOCK_CONVERSATIONS: ConversationItem[] = [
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
    avatar: undefined,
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
    avatar: undefined,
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
    avatar: undefined,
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
    avatar: undefined,
  },
];

const MOCK_MESSAGES: MessageItem[] = [
  {
    id: "msg-001",
    author: "contact",
    text: "Hola, ¿cuánto cuesta una mesa de roble?",
    time: "10:00",
  },
  {
    id: "msg-002",
    author: "ai",
    text: "El precio de la mesa de roble es 450 EUR. ¿Le gustaría un presupuesto?",
    time: "10:05",
    status: "sent",
  },
  {
    id: "msg-003",
    author: "contact",
    text: "Sí, por favor envíeme el presupuesto",
    time: "10:30",
  },
  {
    id: "msg-004",
    author: "contact",
    text: "Estoy muy enojado, el mueble llegó dañado",
    time: "11:00",
  },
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
  {
    id: "msg-007",
    author: "contact",
    text: "Necesito saber el estado de mi proyecto",
    time: "09:00",
  },
  {
    id: "msg-008",
    author: "contact",
    text: "Hola, ¿tienen madera de pino?",
    time: "10:00",
  },
];

const MOCK_CONTACT: ContactContext = {
  id: "c0000001",
  name: "Lucía Martínez",
  phone: "+34600000001",
  email: "lucia@example.com",
  segment: "lead",
  stage: "Lead",
  project: null,
  tags: ["lead", "muebles"],
  notes: null,
};

export default function InboxPage() {
  const [activeId, setActiveId] = useState<string | null>("conv-001");
  const [status] = useState<"idle" | "loading" | "error" | "disconnected">("idle");

  const handleSend = (text: string) => {
    void text;
  };

  const handleToggleAutomode = (id: string, automode: "AI_ON" | "HUMAN") => {
    void id;
    void automode;
  };

  const handleAssign = (id: string) => {
    void id;
  };

  return (
    <div className="flex h-screen flex-col bg-background">
      <ThreeColumnInbox
        conversations={MOCK_CONVERSATIONS}
        activeConversationId={activeId}
        messages={MOCK_MESSAGES.filter((m) => true)}
        contact={activeId === "conv-001" ? MOCK_CONTACT : null}
        onSelectConversation={setActiveId}
        onSendMessage={handleSend}
        onToggleAutomode={handleToggleAutomode}
        onAssign={handleAssign}
        status={status}
      />
    </div>
  );
}
