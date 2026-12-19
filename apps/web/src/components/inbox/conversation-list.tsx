"use client";

import { useRef, useState } from "react";
import { horaLocal } from "@/lib/history/day-groups";
import {
  construirPeticionExportacion,
  descargarExportacion,
  zonaHorariaDelNavegador,
  type ExportFormat,
  type ExportScope,
} from "@/lib/export-download";
import { useVirtualizer } from "@tanstack/react-virtual";
import { cn } from "@/lib/utils";
import { strings } from "@/lib/strings";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import type { ConversationItem, Automode } from "./three-column-inbox";
import {
  countBySegment,
  filterBySegment,
  INBOX_SEGMENTS,
  type InboxSegment,
} from "@/lib/inbox-segment-filter";

/** Altura fija de cada fila. La lista está virtualizada: solo se montan las filas visibles. */
export const CONVERSATION_ROW_HEIGHT = 72;

const SEGMENT_LABEL: Record<InboxSegment, string> = {
  all: strings.inbox.all,
  unanswered: strings.inbox.unanswered,
  in_progress: strings.inbox.inProgress,
};

interface ConversationListProps {
  conversations: ConversationItem[];
  /** Filtro de segmento activo. El estado vive en ThreeColumnInbox para que Alt+flechas use lo mismo. */
  segment: InboxSegment;
  onSegmentChange: (segment: InboxSegment) => void;
  activeId: string | null;
  onSelect: (id: string) => void;
  onToggleAutomode: (id: string, automode: Automode) => void;
  onAssign: (id: string) => void;
}

export function ConversationList({
  conversations,
  segment,
  onSegmentChange,
  activeId,
  onSelect,
  onAssign,
}: ConversationListProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportScope, setExportScope] = useState<ExportScope>("all");
  const [exportFormat, setExportFormat] = useState<ExportFormat>("json");
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [exportBusy, setExportBusy] = useState(false);
  const [exportNotice, setExportNotice] = useState<{ tone: "ok" | "warn" | "error"; text: string } | null>(null);

  const counts = countBySegment(conversations);
  const visible = filterBySegment(conversations, segment);
  const showCheckboxes = exportOpen && exportScope === "selected";

  function togglePicked(id: string) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function exportar() {
    const body = construirPeticionExportacion(exportScope, [...picked], exportFormat, zonaHorariaDelNavegador());
    if (!body) {
      setExportNotice({ tone: "warn", text: strings.inbox.exportNoSelection });
      return;
    }
    setExportBusy(true);
    setExportNotice(null);
    try {
      const res = await descargarExportacion(body);
      setExportNotice(
        res.noEncontradas > 0
          ? { tone: "warn", text: strings.inbox.exportMissing }
          : { tone: "ok", text: strings.inbox.exportDone },
      );
    } catch {
      setExportNotice({ tone: "error", text: strings.inbox.exportError });
    } finally {
      setExportBusy(false);
    }
  }

  const virtualizer = useVirtualizer({
    count: visible.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => CONVERSATION_ROW_HEIGHT,
    overscan: 8,
    getItemKey: (index) => visible[index].id,
  });

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        role="group"
        aria-label={strings.inbox.segmentsLabel}
        className="flex flex-wrap gap-2 border-b border-border px-4 py-2"
      >
        {INBOX_SEGMENTS.map((option) => (
          <Button
            key={option}
            type="button"
            size="sm"
            variant={segment === option ? "default" : "outline"}
            aria-pressed={segment === option}
            onClick={() => onSegmentChange(option)}
            className="h-7 px-2.5 text-xs"
          >
            {SEGMENT_LABEL[option]}
            <span className="ml-1.5 tabular-nums opacity-80">{counts[option]}</span>
          </Button>
        ))}
      </div>
      <div className="flex justify-end px-4 pt-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-expanded={exportOpen}
          aria-controls="export-panel"
          onClick={() => setExportOpen((open) => !open)}
          className="h-7 px-2.5 text-xs"
        >
          {strings.inbox.exportButton}
        </Button>
      </div>
      {exportOpen ? (
        <section
          id="export-panel"
          aria-label={strings.inbox.exportTitle}
          className="space-y-3 border-b border-border px-4 py-3 text-sm"
        >
          <fieldset className="space-y-1">
            <legend className="mb-1 font-medium">{strings.inbox.exportScopeLabel}</legend>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="export-scope"
                value="all"
                checked={exportScope === "all"}
                onChange={() => setExportScope("all")}
                className="h-4 w-4 accent-primary"
              />
              {strings.inbox.exportAll}
            </label>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="export-scope"
                value="selected"
                checked={exportScope === "selected"}
                onChange={() => setExportScope("selected")}
                className="h-4 w-4 accent-primary"
              />
              {strings.inbox.exportSelected}
              <span className="tabular-nums text-muted-foreground">({picked.size})</span>
            </label>
            {exportScope === "selected" ? (
              <p className="text-xs text-muted-foreground">{strings.inbox.exportSelectHint}</p>
            ) : null}
          </fieldset>
          <fieldset className="space-y-1">
            <legend className="mb-1 font-medium">{strings.inbox.exportFormatLabel}</legend>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="export-format"
                value="json"
                checked={exportFormat === "json"}
                onChange={() => setExportFormat("json")}
                className="h-4 w-4 accent-primary"
              />
              {strings.inbox.exportJson}
            </label>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="export-format"
                value="txt"
                checked={exportFormat === "txt"}
                onChange={() => setExportFormat("txt")}
                className="h-4 w-4 accent-primary"
              />
              {strings.inbox.exportTxt}
            </label>
          </fieldset>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              onClick={exportar}
              disabled={exportBusy || (exportScope === "selected" && picked.size === 0)}
            >
              {strings.inbox.exportDownload}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setExportOpen(false)}>
              {strings.inbox.exportClose}
            </Button>
          </div>
          {exportBusy ? (
            <p role="status" className="text-xs text-muted-foreground">{strings.inbox.exportBusy}</p>
          ) : exportNotice ? (
            <p
              role={exportNotice.tone === "error" ? "alert" : "status"}
              className={cn(
                "text-xs",
                exportNotice.tone === "error" ? "text-destructive" : "text-muted-foreground",
              )}
            >
              {exportNotice.text}
            </p>
          ) : null}
        </section>
      ) : null}
      {visible.length === 0 ? (
        <p className="p-6 text-center text-sm text-muted-foreground">{strings.inbox.noSegmentResults}</p>
      ) : null}
    <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto" data-testid="conversation-list">
      <ul
        aria-label={strings.inbox.listLabel}
        className="relative w-full"
        style={{ height: virtualizer.getTotalSize() }}
      >
        {virtualizer.getVirtualItems().map((item) => {
          const conv = visible[item.index];
          const isActive = activeId === conv.id;
          const assignLabel = conv.assignedToMe ? strings.inbox.unassign : strings.inbox.assign;

          return (
            <li
              key={conv.id}
              data-conversation-id={conv.id}
              className={cn(
                "group absolute left-0 top-0 flex w-full items-center gap-2 pr-3 transition-colors",
                isActive ? "bg-primary text-primary-foreground" : "hover:bg-accent",
              )}
              style={{ height: CONVERSATION_ROW_HEIGHT, transform: `translateY(${item.start}px)` }}
            >
              {showCheckboxes ? (
                <input
                  type="checkbox"
                  checked={picked.has(conv.id)}
                  onChange={() => togglePicked(conv.id)}
                  aria-label={`${strings.inbox.exportSelectChat}: ${conv.contactName}`}
                  className="ml-3 h-4 w-4 shrink-0 accent-primary"
                />
              ) : null}
              <button
                type="button"
                onClick={() => onSelect(conv.id)}
                aria-current={isActive ? "true" : undefined}
                className={cn(
                  "flex min-w-0 flex-1 items-center gap-3 self-stretch pr-0 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  showCheckboxes ? "pl-2" : "pl-4",
                )}
              >
                <span
                  aria-hidden="true"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-secondary/50 text-sm font-medium text-secondary-foreground"
                >
                  {conv.contactName.charAt(0).toUpperCase()}
                </span>

                <span className="min-w-0 flex-1">
                  <span className="mb-0.5 flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-semibold">{conv.contactName}</span>
                    <span className="shrink-0 text-xs font-medium" suppressHydrationWarning>{conv.lastMessageAt ? horaLocal(conv.lastMessageAt) : conv.time}</span>
                  </span>
                  <span className="flex items-center justify-between gap-2">
                    <span
                      className={cn(
                        "truncate text-sm",
                        isActive ? "text-primary-foreground/90" : "text-muted-foreground",
                      )}
                    >
                      {conv.preview}
                    </span>
                    {conv.historyState !== undefined && conv.historyState !== "complete" && (
                      <Badge variant="outline" className="shrink-0 px-2 text-xs">
                        {strings.history.badgePartial}
                      </Badge>
                    )}
                    {conv.windowStatus === "closed" && (
                      <Badge variant="outline" className="shrink-0 px-2 text-xs" data-testid="window-closed">
                        {strings.inbox.windowClosedRow}
                      </Badge>
                    )}
                    {conv.unreadCount > 0 && (
                      <span
                        aria-label={strings.inbox.unreadLabel}
                        className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1 text-xs text-primary-foreground"
                      >
                        {conv.unreadCount}
                      </span>
                    )}
                  </span>
                </span>
              </button>

              <div className="flex shrink-0 items-center gap-1">
                <Badge
                  variant={conv.automode === "AI_ON" ? "secondary" : "outline"}
                  className="px-2 text-xs"
                >
                  {conv.automode === "AI_ON" ? strings.inbox.aiOn : strings.inbox.human}
                </Badge>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={assignLabel}
                  title={assignLabel}
                  onClick={() => onAssign(conv.id)}
                >
                  <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                    <path d="M12 5v14M5 12h14" />
                  </svg>
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
    </div>
  );
}
