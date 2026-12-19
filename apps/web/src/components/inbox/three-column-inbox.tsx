"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { strings } from "@/lib/strings";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { EmptyState, ErrorState } from "@/components/ui/index";
import { ConversationList } from "./conversation-list";
import { ConversationView } from "./conversation-view";
import { ContextPanel } from "./context-panel";
import { CommandPalette, type StageMoveTarget } from "./command-palette";
import { headerConnection, type ChannelState } from "./header-status";
import { nextVisibleConversationId } from "./keyboard-nav";
import { filterBySegment, type InboxSegment } from "@/lib/inbox-segment-filter";
import type { ContactSearchResult } from "./crm-types";
import type { HistoryImportState } from "@agency/contracts";
import type { MessageMediaView, MessageQuoteView } from "@/lib/history/view-types";

export type ConversationStatus = "open" | "snoozed" | "closed";
export type Automode = "AI_ON" | "HUMAN";
export type DraftStatus = "pending" | "approved" | "rejected";
export type InboxStatus = "idle" | "loading" | "error" | "disconnected";
/**
 * Motivo de la intervención de la IA en una conversación (CG-11). "escalated": la IA pasó la
 * conversación a un humano. Null o ausente: no hay motivo que mostrar.
 */
export type AiReason = "escalated";

export interface ConversationItem {
  id: string;
  contactName: string;
  contactSegment: string;
  preview: string;
  /** Hora de la vista (respaldo si falta `lastMessageAt`). */
  time: string;
  /** Instante ISO del último mensaje; la hora se muestra en la zona del navegador. */
  lastMessageAt?: string | null;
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
  /** Motivo de la intervención de la IA, si la hay. Se muestra en la cabecera de la conversación. */
  aiReason?: AiReason | null;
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
  /** Aprueba (con `editedBody` si el operador corrigió el texto) o rechaza un borrador. */
  onDraftDecision: (messageId: string, decision: "approve" | "reject", editedBody?: string) => void;
  onToggleAutomode: (id: string, automode: Automode) => void;
  onAssign: (id: string) => void;
  onDismissConflict: (id: string) => void;
  onReload: () => void;
  status: InboxStatus;
  /** Aviso de una acción fallida (asignar, modo, borrador, reintento). Se muestra con role="alert". */
  actionError?: string | null;
  onDismissActionError?: () => void;
  /** CRM (Cmd+K): búsqueda de contactos y cambio de etapa. Opcionales: sin ellos no hay sección de contactos. */
  onSearchContacts?: (query: string) => Promise<ContactSearchResult>;
  onMoveContactStage?: (contactId: string, toStageId: string, expectedStageId: string | null) => Promise<string | null>;
  /** Estado real del canal de WhatsApp (CG-03). Sin él, la cabecera no afirma conexión. */
  channel?: ChannelState;
  /** Conversación cuyo último envío manual la pasó a modo humano (D-15). Aviso con "Deshacer". */
  sentModeChangeId?: string | null;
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
  actionError,
  onDismissActionError,
  onSearchContacts,
  onMoveContactStage,
  channel = "unchecked",
  sentModeChangeId = null,
}: ThreeColumnInboxProps) {
  const [searchQuery, setSearchQuery] = useState("");
  // listOpen: columna de lista en escritorio (md+). mobileListOpen: lista a pantalla completa en móvil.
  const [listOpen, setListOpen] = useState(true);
  const [mobileListOpen, setMobileListOpen] = useState(true);
  const [paletteOpen, setPaletteOpen] = useState(false);
  // Chip de segmento compartido con la lista: Alt+flechas recorre solo lo que la lista muestra (CG-05).
  const [segment, setSegment] = useState<InboxSegment>("all");
  // Cambio de etapa desde el panel de contexto: abre la paleta directamente en el paso de etapa (CG-24).
  const [stageTarget, setStageTarget] = useState<StageMoveTarget | null>(null);

  const query = searchQuery.trim().toLowerCase();
  const filteredConversations = conversations.filter(
    (c) =>
      query === "" ||
      c.contactName.toLowerCase().includes(query) ||
      c.preview.toLowerCase().includes(query),
  );

  // Lo que la lista muestra con el chip activo (búsqueda y segmento). Base de Alt+flechas.
  const visibleConversations = filterBySegment(filteredConversations, segment);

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
      if (e.altKey && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        const next = nextVisibleConversationId(
          visibleConversations.map((c) => c.id),
          activeConversationId,
          e.key === "ArrowDown" ? "next" : "previous",
        );
        if (next === null) return;
        e.preventDefault();
        onSelectConversation(next);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visibleConversations, activeConversationId, activeConv, onToggleAutomode, onSelectConversation]);

  const openStagePalette = () => {
    if (!contact) return;
    setStageTarget({ contactId: contact.id, name: contact.name });
    setPaletteOpen(true);
  };

  const closePalette = () => {
    setPaletteOpen(false);
    setStageTarget(null);
  };


  const connection = headerConnection(status, channel);

  // Al abrir una conversación desde la lista (o la paleta), en móvil se pasa a la vista de conversación.
  const openConversation = (id: string) => {
    onSelectConversation(id);
    setMobileListOpen(false);
  };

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
          <Badge variant={connection.variant} role="status" aria-live="polite">
            {connection.label}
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
            className="hidden md:inline-flex"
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

      {actionError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 border-b border-destructive/40 bg-destructive/5 px-4 py-2 text-sm text-destructive"
        >
          <p>{actionError}</p>
          {onDismissActionError && (
            <Button variant="ghost" size="sm" onClick={onDismissActionError}>
              {strings.inbox.dismissAlert}
            </Button>
          )}
        </div>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Columna 1: lista de conversaciones. En móvil ocupa la pantalla hasta abrir una conversación. */}
        {(listOpen || mobileListOpen) && (
          <aside
            aria-label={strings.inbox.listLabel}
            className={cn(
              "w-full flex-col md:w-[300px] md:border-r md:border-border xl:w-[360px]",
              mobileListOpen ? "flex" : "hidden",
              listOpen ? "md:flex" : "md:hidden",
            )}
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
                // Sin ningún canal: el siguiente paso es conectarlo. Con canal: solo esperar mensajes.
                channel === "none" ? (
                  <EmptyState
                    className="h-full justify-center p-6"
                    title={strings.inbox.empty}
                    description={strings.inbox.emptyNoChannelHint}
                    action={
                      <Button asChild>
                        <Link href="/canales">{strings.inbox.connectChannel}</Link>
                      </Button>
                    }
                  />
                ) : (
                  <EmptyState
                    className="h-full justify-center p-6"
                    title={strings.inbox.empty}
                    description={strings.inbox.emptyHint}
                  />
                )
              ) : filteredConversations.length === 0 ? (
                <EmptyState className="h-full justify-center p-6" title={strings.inbox.noResults} description={strings.inbox.noResultsHint} />
              ) : (
                <ConversationList
                  conversations={filteredConversations}
                  segment={segment}
                  onSegmentChange={setSegment}
                  activeId={activeConversationId}
                  onSelect={openConversation}
                  onToggleAutomode={onToggleAutomode}
                  onAssign={onAssign}
                />
              )}
            </div>
          </aside>
        )}

        {/* Columna 2: conversación. En móvil solo se ve cuando la lista está oculta. */}
        <div
          className={cn(
            "min-w-0 flex-1 flex-col bg-background",
            mobileListOpen ? "hidden md:flex" : "flex",
          )}
        >
          {!mobileListOpen && (
            <div className="shrink-0 border-b border-border p-2 md:hidden">
              <Button variant="ghost" size="sm" onClick={() => setMobileListOpen(true)}>
                {strings.inbox.backToList}
              </Button>
            </div>
          )}
          {activeConv ? (
            <div className="flex min-h-0 flex-1 flex-col">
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
                automodeChangedBySend={sentModeChangeId === activeConv.id}
              />
            </div>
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
            <ContextPanel
              contact={contact}
              onChangeStage={onSearchContacts && onMoveContactStage ? openStagePalette : undefined}
            />
          </aside>
        ) : null}
      </div>

      {paletteOpen && (
        <CommandPalette
          conversations={conversations}
          activeConversation={activeConv}
          stageTarget={stageTarget}
          onClose={closePalette}
          onSelectConversation={openConversation}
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

