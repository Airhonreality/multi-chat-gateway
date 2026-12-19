"use client";

import { useCallback, useEffect, useState } from "react";
import { ThreeColumnInbox } from "@/components/inbox";
import type {
  Automode,
  InboxStatus,
  MessageItem,
} from "@/components/inbox/three-column-inbox";
import type { InboxView } from "@/lib/inbox-view";
import type { ContactSearchResult } from "@/components/inbox/crm-types";
import { strings } from "@/lib/strings";
import type { UiState } from "@/lib/inbox-ui-states";
import { useConversationStream } from "@/lib/use-conversation-stream";

const UI_LOADING_MS = 800;

interface InboxMockPageProps {
  initial: InboxView;
  ui: UiState;
}

function initialStatus(ui: UiState): InboxStatus {
  if (ui === "cargando") return "loading";
  if (ui === "error") return "error";
  if (ui === "desconectado") return "disconnected";
  return "idle";
}

async function fetchView(path: string, init?: RequestInit): Promise<InboxView | null> {
  const res = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", ...init?.headers },
  });
  if (!res.ok) return null;
  const json = (await res.json()) as { view: InboxView };
  return json.view;
}

type MutationResult = { ok: true; view: InboxView } | { ok: false; message: string };

/**
 * Mutación de la bandeja. Si falla, devuelve el mensaje del servidor (`error.message`) para mostrarlo
 * al operador; nunca descarta el error en silencio.
 */
async function postView(path: string, body: unknown): Promise<MutationResult> {
  try {
    const res = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) {
      const json = (await res.json()) as { view: InboxView };
      return { ok: true, view: json.view };
    }
    const json = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
    return { ok: false, message: json?.error?.message || strings.inbox.actionFailed };
  } catch {
    return { ok: false, message: strings.inbox.actionFailed };
  }
}

/**
 * Bandeja conectada al contenedor mock. Cada acción llama a la API, que delega en un caso de
 * uso; la respuesta trae la vista completa y reemplaza el estado local.
 */
export function InboxMockPage({ initial, ui }: InboxMockPageProps) {
  const [view, setView] = useState<InboxView>(initial);
  const [status, setStatus] = useState<InboxStatus>(() => initialStatus(ui));
  const [actionError, setActionError] = useState<string | null>(null);
  // D-15: conversación cuyo último envío manual la pasó a modo humano (aviso con "Deshacer").
  const [sentModeChangeId, setSentModeChangeId] = useState<string | null>(null);

  const reload = useCallback(async (conversationId: string | null) => {
    const query = conversationId ? `?conversationId=${encodeURIComponent(conversationId)}` : "";
    const next = await fetchView(`/api/inbox${query}`);
    if (next) {
      setView(next);
      setStatus("idle");
    } else {
      setStatus("error");
    }
  }, []);

  // El estado "cargando" de la interfaz termina con una lectura real de la bandeja.
  useEffect(() => {
    if (status !== "loading") return;
    const timer = setTimeout(() => void reload(view.activeConversationId), UI_LOADING_MS);
    return () => clearTimeout(timer);
  }, [status, reload, view.activeConversationId]);

  // Mensajes entrantes en vivo: cada evento nuevo de la conversación abierta repinta la vista.
  useConversationStream(view.activeConversationId, () => {
    void reload(view.activeConversationId);
  });

  /** Aplica una mutación. Si falla, muestra el aviso y relee la bandeja para no quedar desfasados. */
  const mutate = async (path: string, body: unknown) => {
    const result = await postView(path, body);
    if (result.ok) {
      setActionError(null);
      setView(result.view);
      return;
    }
    setActionError(result.message);
    await reload(view.activeConversationId);
  };

  const handleSelect = (id: string) => {
    setView((prev) => ({
      ...prev,
      activeConversationId: id,
      messages: [],
      contact: null,
      conversations: prev.conversations.map((c) => (c.id === id ? { ...c, unreadCount: 0 } : c)),
    }));
    void reload(id);
  };

  const handleSendMessage = (text: string) => {
    const convId = view.activeConversationId;
    if (!convId) return;
    const pending: MessageItem = {
      id: `pending-${Date.now()}`,
      author: "human",
      text,
      time: "",
      status: "sending",
    };
    setView((prev) => ({ ...prev, messages: [...prev.messages, pending] }));
    // El envío del operador no exige versión: un inbound ajeno no debe hacer perder el texto.
    void sendAndSync(convId, `/api/inbox/conversations/${convId}/messages`, { text }, pending.id);
  };

  /**
   * Envía y sincroniza. Si la petición no obtiene respuesta válida, el servidor pudo o no registrar
   * el envío: el mensaje pasa a "Desconocido" en vez de quedarse en "Enviando" sin salida. Después se
   * recarga la bandeja, que trae el estado real del servidor.
   */
  const sendAndSync = async (convId: string, path: string, body: unknown, pendingId: string) => {
    const res = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => null);
    const sent = res?.ok ? ((await res.json().catch(() => null)) as { view: InboxView; modeChanged: boolean } | null) : null;
    if (sent) {
      setSentModeChangeId(sent.modeChanged ? convId : null);
      setView(sent.view);
      return;
    }
    setView((prev) => ({
      ...prev,
      messages: prev.messages.map((m) => (m.id === pendingId ? { ...m, status: "unknown" } : m)),
    }));
    await reload(view.activeConversationId);
  };

  const handleRetryMessage = (messageId: string) => {
    void mutate(`/api/inbox/messages/${messageId}/retry`, {});
  };

  const handleDraftDecision = (draftId: string, decision: "approve" | "reject", editedBody?: string) => {
    // Aprobar con texto corregido: el servidor envía editedBody y el borrador queda "approved".
    const body = decision === "approve" ? { decision, editedBody: editedBody ?? null } : { decision };
    void mutate(`/api/inbox/drafts/${draftId}/decision`, body);
  };

  const handleToggleAutomode = (id: string, automode: Automode) => {
    setSentModeChangeId(null);
    void mutate(`/api/inbox/conversations/${id}/automode`, {
      automode,
      expectedVersion: view.versions[id] ?? null,
    });
  };

  const handleAssign = (id: string) => {
    const current = view.conversations.find((c) => c.id === id);
    void mutate(`/api/inbox/conversations/${id}/assign`, { assigned: !current?.assignedToMe });
  };

  const handleSearchContacts = useCallback(async (query: string): Promise<ContactSearchResult> => {
    const res = await fetch(`/api/crm/search?q=${encodeURIComponent(query)}`);
    if (!res.ok) throw new Error(`search ${res.status}`);
    return (await res.json()) as ContactSearchResult;
  }, []);

  const handleMoveContactStage = async (
    contactId: string,
    toStageId: string,
    expectedStageId: string | null,
  ): Promise<string | null> => {
    const res = await fetch(`/api/crm/contacts/${contactId}/stage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ toStageId, expectedStageId }),
    });
    if (!res.ok) {
      const json = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      return json?.error?.message ?? strings.palette.moveStageError;
    }
    await reload(view.activeConversationId);
    return null;
  };

  const handleDismissConflict = (id: string) => {
    setView((prev) => ({
      ...prev,
      conversations: prev.conversations.map((c) => (c.id === id ? { ...c, automodeConflict: false } : c)),
    }));
  };

  return (
    <ThreeColumnInbox
      conversations={view.conversations}
      activeConversationId={view.activeConversationId}
      messages={view.messages}
      contact={view.contact}
      onSelectConversation={handleSelect}
      onSendMessage={handleSendMessage}
      onRetryMessage={handleRetryMessage}
      onDraftDecision={handleDraftDecision}
      onToggleAutomode={handleToggleAutomode}
      onAssign={handleAssign}
      onDismissConflict={handleDismissConflict}
      onReload={() => setStatus("loading")}
      status={status}
      actionError={actionError}
      onDismissActionError={() => setActionError(null)}
      onSearchContacts={handleSearchContacts}
      onMoveContactStage={handleMoveContactStage}
      channel={view.channel}
      sentModeChangeId={sentModeChangeId}
    />
  );
}
