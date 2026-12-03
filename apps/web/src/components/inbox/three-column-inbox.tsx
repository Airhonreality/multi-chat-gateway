"use client";

import { useEffect, useState } from "react";
import { strings } from "@/lib/strings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { EmptyState, ErrorState } from "@/components/ui/index";
import { ConversationList } from "./conversation-list";
import { ConversationView } from "./conversation-view";
import { ContextPanel } from "./context-panel";
import { CommandPalette } from "./command-palette";
import type { ContactSearchResult } from "./crm-types";
import type { HistoryImportState } from "@agency/contracts";
import type { MessageMediaView, MessageQuoteView } from "@/lib/history/view-types";

export type ConversationStatus = "open" | "snoozed" | "closed";
export type Automode = "AI_ON" | "HUMAN";
export type DraftStatus = "pending" | "approved" | "rejected";
export type InboxStatus = "idle" | "loading" | "error" | "disconnected";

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
  /** Asignada al operador actual. */
  assignedToMe?: boolean;
  /** Un agente tomó la conversación mientras la IA tenía un envío en vuelo. */
  automodeConflict?: boolean;
  avatar?: string;
  /** Estado de la importación del historial del chat. Distinto de "complete" = "Historial parcial". */
  historyState?: HistoryImportState;
}

export interface MessageItem {
  id: string;
  author: "contact" | "ai" | "human" | "system";
  text: string;
  time: string;
  status?: "queued" | "sending" | "sent" | "delivered" | "read" | "failed" | "unknown";
  aiStep?: "context" | "analyzer" | "generator" | "validator" | "dispatch";
  /** Presente solo en borradores de la IA que requieren aprobación. */
  draftStatus?: DraftStatus;
  /** Instante ISO del mensaje (historial). Sirve para separadores de día. */
  occurredAt?: string | null;
  /** Cita del mensaje, con el texto del citado. */
  quote?: MessageQuoteView | null;
  /** Medio del mensaje (imagen, audio, video, documento o sticker). */
  media?: MessageMediaView | null;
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
  onRetryMessage: (messageId: string) => void;
  onDraftDecision: (messageId: string, decision: "approve" | "reject") => void;
  onToggleAutomode: (id: string, automode: Automode) => void;
  onAssign: (id: string) => void;
  onDismissConflict: (id: string) => void;
  onReload: () => void;
  status: InboxStatus;
  /** CRM (Cmd+K): búsqueda de contactos y cambio de etapa. Opcionales: sin ellos no hay sección de contactos. */
  onSearchContacts?: (query: string) => Promise<ContactSearchResult>;
  onMoveContactStage?: (contactId: string, toStageId: string, expectedStageId: string | null) => Promise<string | null>;
}

export function ThreeColumnInbox({
  conversations,
  activeConversationId,
  messages,
  contact,
  onSelectConversation,
  onSendMessage,
  onRetryMessage,
  onDraftDecision,
  onToggleAutomode,
  onAssign,
  onDismissConflict,
  onReload,
  status,
  onSearchContacts,
  onMoveContactStage,
}: ThreeColumnInboxProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [listOpen, setListOpen] = useState(true);
  const [paletteOpen, setPaletteOpen] = useState(false);

  const query = searchQuery.trim().toLowerCase();
  const filteredConversations = conversations.filter(
    (c) =>
      query === "" ||
      c.contactName.toLowerCase().includes(query) ||
      c.preview.toLowerCase().includes(query),
  );

  const activeConv = conversations.find((c) => c.id === activeConversationId) ?? null;

  // Atajos globales: Ctrl/Cmd+K, Alt+flechas y Ctrl/Cmd+Shift+A.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (mod && !e.shiftKey && key === "k") {
        e.preventDefault();
        setPaletteOpen((open) => !open);
        return;
      }
      if (mod && e.shiftKey && key === "a" && activeConv) {
        e.preventDefault();
        onToggleAutomode(activeConv.id, activeConv.automode === "AI_ON" ? "HUMAN" : "AI_ON");
        return;
      }
      if (e.altKey && (e.key === "ArrowDown" || e.key === "ArrowUp") && conversations.length > 0) {
        e.preventDefault();
        const offset = e.key === "ArrowDown" ? 1 : -1;
        const index = conversations.findIndex((c) => c.id === activeConversationId);
        const next = index === -1 ? 0 : (index + offset + conversations.length) % conversations.length;
        onSelectConversation(conversations[next].id);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [conversations, activeConversationId, activeConv, onToggleAutomode, onSelectConversation]);

  const headerStatusLabel =
    status === "disconnected"
      ? strings.status.disconnected
      : status === "loading"
        ? strings.status.loading
        : status === "error"
          ? strings.status.error
          : strings.status.online;

  return (
    <div className="flex h-screen flex-col bg-background">
      <header className="flex items-center justify-between border-b border-border bg-background p-4">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-medium text-primary-foreground">
            {strings.app.logoInitials}
          </div>
          <div className="min-w-0">
            <h1 className="text-lg font-semibold">{strings.app.title}</h1>
            <p className="truncate text-xs text-muted-foreground">{strings.app.subtitle}</p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-3">
          <Badge variant={status === "disconnected" || status === "error" ? "destructive" : "default"}>
            {headerStatusLabel}
          </Badge>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setPaletteOpen(true)}
            aria-label={strings.search.label}
          >
            {strings.search.button}
            <span className="ml-2 hidden text-xs text-muted-foreground sm:inline">{strings.search.shortcut}</span>
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setListOpen((open) => !open)}
            aria-label={strings.common.toggleList}
            aria-expanded={listOpen}
          >
            <span className="sr-only">{strings.common.menu}</span>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </Button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Columna 1: lista de conversaciones (tableta y escritorio) */}
        {listOpen && (
          <aside
            aria-label={strings.inbox.listLabel}
            className="hidden w-[300px] flex-col border-r border-border md:flex xl:w-[360px]"
          >
            <div className="border-b border-border p-4">
              <div className="relative">
                <svg
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  aria-hidden="true"
                >
                  <circle cx="11" cy="11" r="8" />
                  <path d="M21 21l-4.35-4.35" />
                </svg>
                <Input
                  aria-label={strings.inbox.searchLabel}
                  placeholder={strings.inbox.searchPlaceholder}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="pl-9"
                />
              </div>
            </div>

            <div className="flex min-h-0 flex-1 flex-col">
              {status === "loading" ? (
                <LoadingState />
              ) : status === "error" ? (
                <ErrorState
                  className="m-4 border-0 bg-transparent"
                  title={strings.inbox.errorTitle}
                  description={strings.inbox.errorHint}
                  action={
                    <Button variant="outline" size="sm" onClick={onReload}>
                      {strings.inbox.reload}
                    </Button>
                  }
                />
              ) : status === "disconnected" ? (
                <ErrorState className="m-4 border-0 bg-transparent" title={strings.status.disconnected} description={strings.inbox.disconnectedHint} />
              ) : conversations.length === 0 ? (
                <EmptyState className="h-full justify-center p-6" title={strings.inbox.empty} description={strings.inbox.emptyHint} />
              ) : filteredConversations.length === 0 ? (
                <EmptyState className="h-full justify-center p-6" title={strings.inbox.noResults} description={strings.inbox.noResultsHint} />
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
          </aside>
        )}

        {/* Columna 2: conversación */}
        <div className="flex min-w-0 flex-1 flex-col bg-background">
          {activeConv ? (
            <ConversationView
              conversation={activeConv}
              messages={messages}
              onSendMessage={onSendMessage}
              onRetryMessage={onRetryMessage}
              onDraftDecision={onDraftDecision}
              onToggleAutomode={onToggleAutomode}
              onAssign={onAssign}
              onDismissConflict={onDismissConflict}
              contactName={contact?.name ?? activeConv.contactName}
              contactPhone={contact?.phone ?? null}
              contactSegment={contact?.segment ?? activeConv.contactSegment}
            />
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center p-6 text-center text-muted-foreground">
              <p>{strings.inbox.noSelection}</p>
            </div>
          )}
        </div>

        {/* Columna 3: panel de contexto (escritorio amplio) */}
        {contact && activeConv ? (
          <aside
            aria-label={strings.context.heading}
            className="hidden w-[360px] flex-col border-l border-border bg-background xl:flex"
          >
            <ContextPanel contact={contact} />
          </aside>
        ) : null}
      </div>

      {paletteOpen && (
        <CommandPalette
          conversations={conversations}
          activeConversation={activeConv}
          onClose={() => setPaletteOpen(false)}
          onSelectConversation={onSelectConversation}
          onToggleAutomode={onToggleAutomode}
          onAssign={onAssign}
          onSearchContacts={onSearchContacts}
          onMoveContactStage={onMoveContactStage}
        />
      )}
    </div>
  );
}

function LoadingState() {
  return (
    <div className="flex flex-col gap-3 p-4" role="status" aria-live="polite">
      <span className="sr-only">{strings.inbox.loading}</span>
      {Array.from({ length: 5 }).map((_, i) => (
        <div key={i} className="flex items-center gap-3" aria-hidden="true">
          <div className="h-8 w-8 animate-pulse rounded-full bg-muted" />
          <div className="flex-1 space-y-2">
            <div className="h-3 w-2/3 animate-pulse rounded bg-muted" />
            <div className="h-3 w-1/2 animate-pulse rounded bg-muted" />
          </div>
        </div>
      ))}
    </div>
  );
}

