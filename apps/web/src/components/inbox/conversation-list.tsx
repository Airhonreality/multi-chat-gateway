"use client";

import { useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { cn } from "@/lib/utils";
import { strings } from "@/lib/strings";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import type { ConversationItem, Automode } from "./three-column-inbox";

/** Altura fija de cada fila. La lista está virtualizada: solo se montan las filas visibles. */
export const CONVERSATION_ROW_HEIGHT = 72;

interface ConversationListProps {
  conversations: ConversationItem[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onToggleAutomode: (id: string, automode: Automode) => void;
  onAssign: (id: string) => void;
}

export function ConversationList({
  conversations,
  activeId,
  onSelect,
  onAssign,
}: ConversationListProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const virtualizer = useVirtualizer({
    count: conversations.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => CONVERSATION_ROW_HEIGHT,
    overscan: 8,
    getItemKey: (index) => conversations[index].id,
  });

  return (
    <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto" data-testid="conversation-list">
      <ul
        aria-label={strings.inbox.listLabel}
        className="relative w-full"
        style={{ height: virtualizer.getTotalSize() }}
      >
        {virtualizer.getVirtualItems().map((item) => {
          const conv = conversations[item.index];
          const isActive = activeId === conv.id;
          const showAssign = isActive || hoveredId === conv.id;

          return (
            <li
              key={conv.id}
              data-conversation-id={conv.id}
              onMouseEnter={() => setHoveredId(conv.id)}
              onMouseLeave={() => setHoveredId(null)}
              className={cn(
                "group absolute left-0 top-0 flex w-full items-center gap-2 pr-3 transition-colors",
                isActive ? "bg-primary text-primary-foreground" : "hover:bg-accent",
              )}
              style={{ height: CONVERSATION_ROW_HEIGHT, transform: `translateY(${item.start}px)` }}
            >
              <button
                type="button"
                onClick={() => onSelect(conv.id)}
                aria-current={isActive ? "true" : undefined}
                className="flex min-w-0 flex-1 items-center gap-3 self-stretch pl-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
                    <span className="shrink-0 text-[10px] font-medium">{conv.time}</span>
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
                      <Badge variant="outline" className="shrink-0 px-2 text-[10px]">
                        {strings.history.badgePartial}
                      </Badge>
                    )}
                    {conv.unreadCount > 0 && (
                      <span
                        aria-label={strings.inbox.unreadLabel}
                        className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1 text-[10px] text-primary-foreground"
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
                  className="px-2 text-[10px]"
                >
                  {conv.automode === "AI_ON" ? strings.inbox.aiOn : strings.inbox.human}
                </Badge>
                {showAssign && (
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={conv.assignedToMe ? strings.inbox.unassign : strings.inbox.assign}
                    title={conv.assignedToMe ? strings.inbox.unassign : strings.inbox.assign}
                    onClick={() => onAssign(conv.id)}
                  >
                    <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                      <path d="M12 5v14M5 12h14" />
                    </svg>
                  </Button>
                )}
              </div>

              {conv.windowStatus === "closed" && (
                <span
                  aria-label={strings.inbox.windowClosed}
                  title={strings.inbox.windowClosed}
                  className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-muted"
                />
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
