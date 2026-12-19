"use client";

import { useEffect, useRef, useState } from "react";
import { Command } from "cmdk";
import { strings } from "@/lib/strings";
import type { Automode, ConversationItem } from "./three-column-inbox";
import type { ContactHit, ContactSearchResult, CrmStageOption } from "./crm-types";

/** Contacto del que se abre directamente el paso "mover etapa" (botón del panel de contexto, CG-24). */
export interface StageMoveTarget {
  contactId: string;
  name: string;
}

export interface CommandPaletteProps {
  conversations: ConversationItem[];
  activeConversation: ConversationItem | null;
  /**
   * Si se pasa, la paleta abre buscando ese contacto y, al encontrarlo, entra en el paso de etapa.
   * Es la misma ruta que buscar el contacto y elegir "Mover etapa", sin el paso intermedio.
   */
  stageTarget?: StageMoveTarget | null;
  onClose: () => void;
  onSelectConversation: (id: string) => void;
  onToggleAutomode: (id: string, automode: Automode) => void;
  onAssign: (id: string) => void;
  /** Búsqueda global de contactos. Sin este callback la paleta no muestra la sección de contactos. */
  onSearchContacts?: (query: string) => Promise<ContactSearchResult>;
  /** Mueve el contacto de etapa. Devuelve el mensaje de error, o null si salió bien. */
  onMoveContactStage?: (contactId: string, toStageId: string, expectedStageId: string | null) => Promise<string | null>;
}

const MIN_CONTACT_QUERY = 2;
const SEARCH_DEBOUNCE_MS = 150;

/**
 * Buscador de conversaciones, contactos y acciones (Ctrl/Cmd+K). Se monta solo cuando está abierto.
 * Desde un contacto se pasa a "mover etapa": solo se ofrecen etapas válidas según la máquina de
 * transiciones (las demás se muestran deshabilitadas con el motivo). Escape o clic fuera cierran.
 */
export function CommandPalette({
  conversations,
  activeConversation,
  stageTarget = null,
  onClose,
  onSelectConversation,
  onToggleAutomode,
  onAssign,
  onSearchContacts,
  onMoveContactStage,
}: CommandPaletteProps) {
  const [search, setSearch] = useState(stageTarget?.name ?? "");
  const stageJumpDone = useRef(false);
  const [contacts, setContacts] = useState<ContactSearchResult | null>(null);
  const [searching, setSearching] = useState(false);
  const [contactError, setContactError] = useState(false);
  const [selected, setSelected] = useState<ContactHit | null>(null);
  const [stages, setStages] = useState<CrmStageOption[]>([]);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const query = search.trim();
  const q = query.toLowerCase();

  // Búsqueda de contactos con antirrebote. Una respuesta vieja no pisa a la última consulta.
  useEffect(() => {
    if (!onSearchContacts || selected || query.length < MIN_CONTACT_QUERY) {
      setContacts(null);
      setSearching(false);
      setContactError(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(() => {
      onSearchContacts(query)
        .then((result) => {
          if (cancelled) return;
          if (stageTarget && !stageJumpDone.current) {
            const hit = result.hits.find((h) => h.contactId === stageTarget.contactId);
            if (hit) {
              stageJumpDone.current = true;
              setStages(result.stages);
              setMoveError(null);
              setSelected(hit);
              setSearch("");
              return;
            }
          }
          setContacts(result);
          setContactError(false);
        })
        .catch(() => {
          if (cancelled) return;
          setContacts(null);
          setContactError(true);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // onSearchContacts se toma en el momento de la consulta: depende solo del texto y del modo.
  }, [query, selected, stageTarget]);

  const runAndClose = (action: () => void) => {
    action();
    onClose();
  };

  const startMove = (hit: ContactHit) => {
    setStages(contacts?.stages ?? []);
    setMoveError(null);
    setSelected(hit);
    setSearch("");
  };

  const moveTo = async (stage: CrmStageOption) => {
    if (!selected || !onMoveContactStage) return;
    setMoving(true);
    setMoveError(null);
    const message = await onMoveContactStage(selected.contactId, stage.id, selected.stageId);
    setMoving(false);
    if (message) setMoveError(message);
    else onClose();
  };

  const filteredConversations = conversations.filter(
    (conv) => q === "" || conv.contactName.toLowerCase().includes(q) || conv.preview.toLowerCase().includes(q),
  );
  const actions = [
    {
      key: "automode",
      label: strings.palette.toggleAutomode,
      disabled: !activeConversation,
      run: () => {
        if (!activeConversation) return;
        onToggleAutomode(activeConversation.id, activeConversation.automode === "AI_ON" ? "HUMAN" : "AI_ON");
      },
    },
    {
      key: "assign",
      label: strings.palette.assign,
      disabled: !activeConversation,
      run: () => {
        if (activeConversation) onAssign(activeConversation.id);
      },
    },
  ].filter((a) => q === "" || a.label.toLowerCase().includes(q));

  const contactHits = contacts?.hits ?? [];
  const nothingToShow =
    selected === null &&
    filteredConversations.length === 0 &&
    actions.length === 0 &&
    contactHits.length === 0 &&
    !searching;

  const groupClass = "text-xs text-muted-foreground [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5";
  const itemClass =
    "flex cursor-pointer items-center justify-between rounded-md px-3 py-2 text-sm text-foreground aria-selected:bg-accent aria-disabled:cursor-not-allowed aria-disabled:opacity-50";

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
        <Command label={strings.palette.title} loop shouldFilter={false} className="flex flex-col">
          {selected === null ? (
            <div className="border-b border-border p-3">
              <Command.Input
                autoFocus
                value={search}
                onValueChange={setSearch}
                placeholder={strings.palette.placeholder}
                aria-label={strings.palette.placeholder}
                className="w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
              />
            </div>
          ) : (
            <div className="border-b border-border p-3 text-sm font-medium">
              {strings.palette.moveStageFor} {selected.displayName}
            </div>
          )}

          <Command.List className="max-h-[50vh] overflow-y-auto p-2">
            {selected === null ? (
              <>
                {filteredConversations.length > 0 && (
                  <Command.Group heading={strings.palette.conversations} className={groupClass}>
                    {filteredConversations.map((conv) => (
                      <Command.Item
                        key={conv.id}
                        value={`conversacion ${conv.id}`}
                        onSelect={() => runAndClose(() => onSelectConversation(conv.id))}
                        className={itemClass}
                      >
                        <span className="truncate font-medium">{conv.contactName}</span>
                        <span className="ml-3 truncate text-xs text-muted-foreground">{conv.preview}</span>
                      </Command.Item>
                    ))}
                  </Command.Group>
                )}

                {onSearchContacts && (
                  <Command.Group heading={strings.palette.contacts} className={`mt-2 ${groupClass}`}>
                    {query.length < MIN_CONTACT_QUERY && (
                      <p className="px-3 py-2 text-xs text-muted-foreground">{strings.palette.contactsHint}</p>
                    )}
                    {query.length >= MIN_CONTACT_QUERY && searching && (
                      <p role="status" className="px-3 py-2 text-xs text-muted-foreground">
                        {strings.palette.searching}
                      </p>
                    )}
                    {query.length >= MIN_CONTACT_QUERY && contactError && (
                      <p role="alert" className="px-3 py-2 text-xs text-destructive">
                        {strings.palette.contactSearchError}
                      </p>
                    )}
                    {query.length >= MIN_CONTACT_QUERY && !searching && !contactError && contacts && contactHits.length === 0 && (
                      <p className="px-3 py-2 text-xs text-muted-foreground">{strings.palette.contactsEmpty}</p>
                    )}
                    {contactHits.map((hit) => (
                      <Command.Item
                        key={hit.contactId}
                        value={`contacto ${hit.contactId}`}
                        onSelect={() => startMove(hit)}
                        data-testid="palette-contact"
                        className={itemClass}
                      >
                        <span className="truncate font-medium">{hit.displayName}</span>
                        <span className="ml-3 truncate text-xs text-muted-foreground">
                          {hit.stageName ?? strings.common.emptyValue}
                          {hit.phoneE164 ? ` · ${hit.phoneE164}` : ""}
                        </span>
                      </Command.Item>
                    ))}
                  </Command.Group>
                )}

                {actions.length > 0 && (
                  <Command.Group heading={strings.palette.actions} className={`mt-2 ${groupClass}`}>
                    {actions.map((action) => (
                      <Command.Item
                        key={action.key}
                        disabled={action.disabled}
                        value={`accion ${action.key}`}
                        onSelect={() => runAndClose(action.run)}
                        className="cursor-pointer rounded-md px-3 py-2 text-sm text-foreground aria-selected:bg-accent aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                      >
                        {action.label}
                      </Command.Item>
                    ))}
                  </Command.Group>
                )}
              </>
            ) : (
              <>
                <Command.Item
                  value="volver"
                  onSelect={() => setSelected(null)}
                  className="cursor-pointer rounded-md px-3 py-2 text-sm text-muted-foreground aria-selected:bg-accent"
                >
                  {strings.palette.back}
                </Command.Item>
                <Command.Group heading={strings.palette.moveStage} className={`mt-2 ${groupClass}`}>
                  {stages.map((stage) => {
                    const isCurrent = stage.id === selected.stageId;
                    const allowed = selected.allowedStageIds.includes(stage.id);
                    const reason = isCurrent ? strings.palette.currentStage : allowed ? null : strings.palette.stageNotAllowed;
                    return (
                      <Command.Item
                        key={stage.id}
                        value={`etapa ${stage.id}`}
                        disabled={!allowed || moving}
                        data-testid="palette-stage"
                        data-allowed={allowed ? "true" : "false"}
                        onSelect={() => void moveTo(stage)}
                        className={itemClass}
                      >
                        <span className="font-medium">{stage.name}</span>
                        {reason && <span className="ml-3 text-xs text-muted-foreground">{reason}</span>}
                      </Command.Item>
                    );
                  })}
                </Command.Group>
                {moveError && (
                  <p role="alert" className="px-3 py-2 text-xs text-destructive">
                    {moveError}
                  </p>
                )}
              </>
            )}
            {nothingToShow && <p className="px-3 py-6 text-center text-sm text-muted-foreground">{strings.palette.empty}</p>}
          </Command.List>
        </Command>
        <div className="border-t border-border px-4 py-2 text-xs text-muted-foreground">
          <p className="font-medium">{strings.palette.shortcuts}</p>
          <ul>
            {strings.palette.shortcutList.map((shortcut) => (
              <li key={shortcut.keys}>
                <kbd className="font-mono">{shortcut.keys}</kbd> {shortcut.action}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
