"use client";

import { useState } from "react";
import { strings } from "@/lib/strings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { ConversationList } from "./conversation-list";
import { ConversationView } from "./conversation-view";
import { ContextPanel } from "./context-panel";

export type ConversationStatus = "open" | "snoozed" | "closed";
export type Automode = "AI_ON" | "HUMAN";

export interface ConversationItem {
  id: string;
  contactName: string;
  contactSegment: string;
  preview: string;
  time: string;
  unreadCount: number;
  automode: Automode;
  status: ConversationStatus;
  windowStatus: "open" | "closed";
  avatar?: string;
}

export interface MessageItem {
  id: string;
  author: "contact" | "ai" | "human" | "system";
  text: string;
  time: string;
  status?: "queued" | "sending" | "sent" | "delivered" | "read" | "failed" | "unknown";
  aiStep?: "context" | "analyzer" | "generator" | "validator" | "dispatch";
}

export interface ContactContext {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  segment: string;
  stage: string | null;
  project: string | null;
  tags: string[];
  notes: string | null;
}

export interface ThreeColumnInboxProps {
  conversations: ConversationItem[];
  activeConversationId: string | null;
  messages: MessageItem[];
  contact: ContactContext | null;
  onSelectConversation: (id: string) => void;
  onSendMessage: (text: string) => void;
  onToggleAutomode: (id: string, automode: Automode) => void;
  onAssign: (id: string) => void;
  status: "idle" | "loading" | "error" | "disconnected";
}

export function ThreeColumnInbox({
  conversations,
  activeConversationId,
  messages,
  contact,
  onSelectConversation,
  onSendMessage,
  onToggleAutomode,
  onAssign,
  status,
}: ThreeColumnInboxProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(true);

  const filteredConversations = conversations.filter((c) =>
    c.contactName.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const activeConv = conversations.find((c) => c.id === activeConversationId);

  return (
    <div className="flex h-screen flex-col bg-background">
      {/* Header */}
      <header className="flex items-center justify-between border-b border-border bg-background p-4">
        <div className="flex items-center gap-3">
          <div className="h-8 w-8 rounded-full bg-primary flex items-center justify-center text-white text-sm font-medium">
            AC
          </div>
          <div>
            <h1 className="text-lg font-semibold">{strings.app.title}</h1>
            <p className="text-xs text-muted-foreground">{strings.app.subtitle}</p>
          </div>
        </div>

        <div className="flex items-center gap-4">
          <Badge variant={status === "disconnected" ? "destructive" : "default"}>
            {status === "disconnected" ? strings.status.disconnected : strings.status.online}
          </Badge>
          <Button variant="ghost" size="icon" onClick={() => setSidebarOpen(!sidebarOpen)}>
            <span className="sr-only">Menú</span>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </Button>
        </div>
      </header>

      <div className="flex-1 flex overflow-hidden">
        {/* Columna 1: Lista de conversaciones */}
        {!sidebarOpen ? null : (
          <div className="hidden md:flex flex-col border-r border-border w-[380px] max-w-[60vw]">
            <div className="p-4 border-b border-border">
              <div className="relative">
                <Input
                  placeholder={strings.inbox.searching}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="pl-9"
                />
                <svg
                  className="absolute left-3 top-3 h-4 w-4 text-muted-foreground"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <circle cx="11" cy="11" r="8" />
                  <path d="M21 21l-4.35-4.35" />
                </svg>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto">
              {status === "error" ? (
                <EmptyState
                  title={strings.errors.generic}
                  subtitle="Intente recargar la página."
                  actionLabel="Reintentar"
                />
              ) : status === "disconnected" ? (
                <EmptyState
                  title={strings.status.disconnected}
                  subtitle="No hay conexión con el servidor de mensajería."
                />
              ) : filteredConversations.length === 0 ? (
                <EmptyState
                  title={strings.inbox.noResults}
                  subtitle="Pruebe con otro término de búsqueda."
                />
              ) : (
                <ConversationList
                  conversations={filteredConversations}
                  activeId={activeConversationId}
                  onSelect={onSelectConversation}
                  onToggleAutomode={onToggleAutomode}
                  onAssign={onAssign}
                />
              )}
            </div>
          </div>
        )}

        {/* Divisor */}
        {sidebarOpen && <Separator orientation="vertical" className="h-full" />}

        {/* Columna 2: Conversación */}
        <div className="flex-1 flex flex-col min-w-0 bg-background">
          {activeConversationId && activeConv ? (
            <ConversationView
              conversation={activeConv}
              messages={messages}
              contact={contact}
              onSendMessage={onSendMessage}
              onToggleAutomode={onToggleAutomode}
              onAssign={onAssign}
            />
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground">
              <p>{strings.inbox.empty}</p>
            </div>
          )}
        </div>

        {/* Columna 3: Panel de contexto */}
        {contact && activeConversationId ? (
          <div className="hidden md:flex flex-col border-l border-border w-[420px] bg-background">
            <ContextPanel contact={contact} />
          </div>
        ) : null}
      </div>
    </div>
  );
}

function EmptyState({
  title,
  subtitle,
  actionLabel,
}: {
  title: string;
  subtitle: string;
  actionLabel?: string;
}) {
  return (
    <div className="flex flex-col items-center justify-center h-full text-muted-foreground">
      <svg
        className="mb-4 h-12 w-12 opacity-50"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      >
        <rect width="18" height="18" x="3" y="3" rx="2" ry="2" />
        <path d="M3 9l18 6" />
      </svg>
      <h3 className="text-sm font-medium">{title}</h3>
      <p className="text-xs mt-1">{subtitle}</p>
    </div>
  );
}
