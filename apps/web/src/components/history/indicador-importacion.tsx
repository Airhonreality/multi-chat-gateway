"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import type { HistoryProgress } from "@agency/contracts";
import { HISTORY_POLL_INTERVAL_MS, indicadorVisible, textoIndicadorImportacion } from "@/lib/history/progress";
import { fetchHistoryStatus } from "@/lib/history/status-client";
import { strings } from "@/lib/strings";

interface IndicadorImportacionProps {
  channelId: string;
}

/**
 * Indicador de avance del historial en la cabecera de la tarjeta de WhatsApp. Visible sin desplegar
 * "Historial de mensajes". Sondea `/api/history/status` cada 3 s solo mientras la importación está
 * pendiente o en curso; si no, no muestra nada y deja de consultar.
 */
export function IndicadorImportacion({ channelId }: IndicadorImportacionProps) {
  const [progress, setProgress] = useState<HistoryProgress | null>(null);
  const query = `?channelId=${encodeURIComponent(channelId)}`;

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const consultar = async () => {
      const result = await fetchHistoryStatus(query);
      if (cancelled) return;
      if (result.ok) {
        setProgress(result.progress);
        if (!indicadorVisible(result.progress.state)) return;
      }
      timer = setTimeout(consultar, HISTORY_POLL_INTERVAL_MS);
    };

    consultar();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [query]);

  const texto = progress ? textoIndicadorImportacion(progress) : null;
  if (texto === null) return null;

  return (
    <p role="status" aria-live="polite" aria-label={strings.history.indicador.etiqueta} className="flex items-center gap-2 text-sm text-muted-foreground">
      <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden="true" />
      <span>{texto}</span>
    </p>
  );
}
