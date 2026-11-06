"use client";

import { useEffect } from "react";
import { Command } from "cmdk";
import { strings } from "@/lib/strings";
import type { Automode, ConversationItem } from "./three-column-inbox";

export interface CommandPaletteProps {
  conversations: ConversationItem[];
  activeConversation: ConversationItem | null;
  onClose: () => void;
  onSelectConversation: (id: string) => void;
  onToggleAutomode: (id: string, automode: Automode) => void;
  onAssign: (id: string) => void;
}

/**
 * Buscador de conversaciones y acciones (Ctrl/Cmd+K). Se monta solo cuando está abierto.
 * Escape o clic fuera cierran la paleta.
 */
export function CommandPalette({
  conversations,
  activeConversation,
  onClose,
  onSelectConversation,
  onToggleAutomode,
  onAssign,
}: CommandPaletteProps) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const runAndClose = (action: () => void) => {
    action();
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-4 pt-[12vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={strings.palette.title}
        className="w-full max-w-lg overflow-hidden rounded-lg border border-border bg-background shadow-lg"
      >
        <Command label={strings.palette.title} loop className="flex flex-col">
          <div className="border-b border-border p-3">
            <Command.Input
              autoFocus
              placeholder={strings.palette.placeholder}
              aria-label={strings.palette.placeholder}
              className="w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            />
          </div>
          <Command.List className="max-h-[50vh] overflow-y-auto p-2">
            <Command.Empty className="px-3 py-6 text-center text-sm text-muted-foreground">
              {strings.palette.empty}
            </Command.Empty>

            <Command.Group
              heading={strings.palette.conversations}
              className="text-xs text-muted-foreground [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5"
            >
              {conversations.map((conv) => (
                <Command.Item
                  key={conv.id}
                  value={`${conv.contactName} · ${conv.preview} · ${conv.id}`}
                  onSelect={() => runAndClose(() => onSelectConversation(conv.id))}
                  className="flex cursor-pointer items-center justify-between rounded-md px-3 py-2 text-sm text-foreground aria-selected:bg-accent"
                >
                  <span className="truncate font-medium">{conv.contactName}</span>
                  <span className="ml-3 truncate text-xs text-muted-foreground">{conv.preview}</span>
                </Command.Item>
              ))}
            </Command.Group>

            <Command.Group
              heading={strings.palette.actions}
              className="mt-2 text-xs text-muted-foreground [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5"
            >
              <Command.Item
                disabled={!activeConversation}
                value={strings.palette.toggleAutomode}
                onSelect={() =>
                  runAndClose(() => {
                    if (!activeConversation) return;
                    onToggleAutomode(
                      activeConversation.id,
                      activeConversation.automode === "AI_ON" ? "HUMAN" : "AI_ON",
                    );
                  })
                }
                className="cursor-pointer rounded-md px-3 py-2 text-sm text-foreground aria-selected:bg-accent aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
              >
                {strings.palette.toggleAutomode}
              </Command.Item>
              <Command.Item
                disabled={!activeConversation}
                value={strings.palette.assign}
                onSelect={() => runAndClose(() => activeConversation && onAssign(activeConversation.id))}
                className="cursor-pointer rounded-md px-3 py-2 text-sm text-foreground aria-selected:bg-accent aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
              >
                {strings.palette.assign}
              </Command.Item>
            </Command.Group>
          </Command.List>
        </Command>
        <p className="border-t border-border px-4 py-2 text-xs text-muted-foreground">
          {strings.palette.shortcutsHint}
        </p>
      </div>
    </div>
  );
}
