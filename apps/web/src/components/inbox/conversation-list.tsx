"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";
import { strings } from "@/lib/strings";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import type { ConversationItem, Automode } from "./three-column-inbox";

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
  onToggleAutomode,
  onAssign,
}: ConversationListProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  return (
    <div className="flex flex-col h-full">
      {conversations.map((conv) => {
        const isActive = activeId === conv.id;
        const showActions = isActive || hoveredId === conv.id;

        return (
          <div
            key={conv.id}
            onMouseEnter={() => setHoveredId(conv.id)}
            onMouseLeave={() => setHoveredId(null)}
            className={cn(
              "group flex items-center gap-3 px-4 py-3 cursor-pointer transition-colors",
              isActive
                ? "bg-primary text-primary-foreground"
                : "hover:bg-accent",
            )}
            onClick={() => onSelect(conv.id)}
          >
            <div className="h-8 w-8 rounded-full bg-secondary/50 flex items-center justify-center text-sm font-medium text-secondary-foreground group-hover:bg-secondary">
              {conv.contactName.charAt(0).toUpperCase()}
            </div>

            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between mb-0.5">
                <h4 className={cn("text-sm font-semibold truncate", isActive ? "" : "text-foreground")}>
                  {conv.contactName}
                </h4>
                <span className="text-[10px] font-medium">{conv.time}</span>
              </div>
              <div className="flex items-center justify-between">
                <p className={cn("text-sm truncate text-muted-foreground", isActive ? "text-primary-foreground/90" : "")}>
                  {conv.preview}
                </p>
                {conv.unreadCount > 0 && (
                  <span className="h-5 w-5 rounded-full bg-primary text-[10px] text-primary-foreground flex items-center justify-center">
                    {conv.unreadCount}
                  </span>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
              <Badge
                variant={conv.automode === "AI_ON" ? "secondary" : "outline"}
                className="text-[10px] px-2"
              >
                {conv.automode === "AI_ON" ? strings.inbox.aiOn : strings.inbox.human}
              </Badge>
              {showActions && (
                <Button variant="ghost" size="icon" onClick={(e) => {
                  e.stopPropagation();
                  onAssign(conv.id);
                }}>
                  <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M12 5v14M5 12h14" />
                  </svg>
                </Button>
              )}
            </div>

            {conv.windowStatus === "closed" && (
              <div className="w-1 h-1 rounded-full bg-amber-500" />
            )}
          </div>
        );
      })}
    </div>
  );
}
