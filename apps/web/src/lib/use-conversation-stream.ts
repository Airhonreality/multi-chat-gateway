"use client";

import { useEffect, useRef } from "react";

export interface StreamNotice {
  type: string;
  seq: number | null;
}

/**
 * Suscribe la bandeja al stream SSE de una conversación. EventSource reconecta solo y reenvía
 * Last-Event-ID (último seq). Los eventos con seq ya vistos se ignoran; `resync` pide recargar.
 */
export function useConversationStream(
  conversationId: string | null,
  onNotice: (notice: StreamNotice) => void,
): void {
  const handlerRef = useRef(onNotice);
  handlerRef.current = onNotice;

  useEffect(() => {
    if (!conversationId || typeof EventSource === "undefined") return;
    const source = new EventSource(`/api/realtime/stream?channel=conv:${encodeURIComponent(conversationId)}`);
    let lastSeq = -1;
    // Estado observable de la conexión (también lo usan las pruebas E2E).
    source.onopen = () => {
      document.documentElement.dataset.realtime = "open";
    };
    source.onerror = () => {
      document.documentElement.dataset.realtime = "reconnecting";
    };

    const handle = (type: string) => (raw: MessageEvent<string>) => {
      const data = JSON.parse(raw.data) as { seq?: number };
      const seq = typeof data.seq === "number" ? data.seq : null;
      if (seq !== null) {
        if (seq <= lastSeq) return;
        lastSeq = seq;
      }
      handlerRef.current({ type, seq });
    };

    const onMessage = handle("message.created");
    source.addEventListener("message.created", onMessage);
    // Un mensaje que llegó fuera de orden reasignó seq de otros: el aviso lleva el cursor del chat y la vista recarga.
    source.addEventListener("message.reordered", handle("message.reordered"));
    source.addEventListener("message.status", onMessage);
    source.addEventListener("resync", handle("resync"));

    return () => {
      source.close();
      document.documentElement.dataset.realtime = "closed";
    };
  }, [conversationId]);
}
