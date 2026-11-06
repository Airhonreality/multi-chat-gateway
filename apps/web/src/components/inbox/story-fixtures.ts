import type { ConversationItem, ContactContext, MessageItem } from "./three-column-inbox";

/** Datos de ejemplo para Storybook. Solo los usan los stories. */
export const storyConversation: ConversationItem = {
  id: "conv-1",
  contactName: "Lucía Martínez",
  contactSegment: "lead",
  preview: "Sí, por favor envíeme el presupuesto",
  time: "10:30",
  unreadCount: 1,
  automode: "AI_ON",
  status: "open",
  windowStatus: "open",
};

export const storyContact: ContactContext = {
  id: "c-1",
  name: "Lucía Martínez",
  phone: "+34600000001",
  email: "lucia@example.com",
  segment: "Leads",
  stage: "Lead",
  project: null,
  tags: ["lead", "muebles"],
  notes: null,
};

export const storyContactMessage: MessageItem = {
  id: "msg-1",
  author: "contact",
  text: "Hola, ¿cuánto cuesta una mesa de roble?",
  time: "10:00",
};

export const storyConversationList: ConversationItem[] = [
  storyConversation,
  {
    id: "conv-2",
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
    id: "conv-3",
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

export function buildVolumeList(count: number): ConversationItem[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `vol-${i}`,
    contactName: `Cliente de prueba ${i + 1}`,
    contactSegment: "lead",
    preview: `Mensaje de prueba ${i + 1}`,
    time: "08:00",
    unreadCount: i % 5 === 0 ? 1 : 0,
    automode: i % 2 === 0 ? "AI_ON" : "HUMAN",
    status: "open",
    windowStatus: "open",
  }));
}
