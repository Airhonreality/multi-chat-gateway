"use client";

import { useEffect, useId, useRef, useState } from "react";
import { HistoryProgress, type HistoryControlCommand } from "@agency/contracts";
import {
  HISTORY_POLL_INTERVAL_MS,
  historyControlAvailability,
  historyPercent,
  historyStateBadge,
  ordenAplicada,
  shouldPollHistory,
} from "@/lib/history/progress";
import { strings } from "@/lib/strings";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Progress } from "@/components/ui/progress";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { MoreHorizontal } from "lucide-react";

interface HistoryImportPanelProps {
  /** Canal Baileys a consultar. Sin valor, la UI muestra el agregado de la organización. */
  channelId?: string;
}

type StatusResult = { ok: true; progress: HistoryProgress } | { ok: false };

async function fetchStatus(query: string): Promise<StatusResult> {
  try {
    const response = await fetch(`/api/history/status${query}`, { cache: "no-store", credentials: "same-origin" });
    if (!response.ok) return { ok: false };
    const parsed = HistoryProgress.safeParse(await response.json());
    return parsed.success ? { ok: true, progress: parsed.data } : { ok: false };
  } catch {
    return { ok: false };
  }
}

/**
 * Panel "Importando historial" (docs/08 §13.5). Consulta `/api/history/status` cada 3 s mientras la
 * importación no está completa. Por defecto muestra un indicador compacto; pausar, reanudar y reintentar
 * fallidos están en "Más opciones" (1.4).
 */
export function HistoryImportPanel({ channelId }: HistoryImportPanelProps) {
  const titleId = useId();
  const query = channelId ? `?channelId=${encodeURIComponent(channelId)}` : "";
  const [progress, setProgress] = useState<HistoryProgress | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [actionFailed, setActionFailed] = useState(false);
  const [pendingAction, setPendingAction] = useState<HistoryControlCommand["action"] | null>(null);
  const [controlPending, setControlPending] = useState(false);
  // `updatedAt` del progreso al enviar una orden que quedó pendiente (202). Se limpia cuando el gateway la aplica.
  const ordenPendienteDesde = useRef<string | null>(null);
  const shouldPoll = progress === null || shouldPollHistory(progress.state);

  useEffect(() => {
    if (!shouldPoll) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const tick = async () => {
      const result = await fetchStatus(query);
      if (cancelled) return;
      if (result.ok) {
        setProgress(result.progress);
        setLoadFailed(false);
        if (ordenPendienteDesde.current !== null && ordenAplicada(ordenPendienteDesde.current, result.progress)) {
          ordenPendienteDesde.current = null;
          setControlPending(false);
        }
        if (!shouldPollHistory(result.progress.state)) return;
      } else {
        setLoadFailed(true);
      }
      timer = setTimeout(() => void tick(), HISTORY_POLL_INTERVAL_MS);
    };

    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [shouldPoll, query]);

  const runAction = async (action: HistoryControlCommand["action"]) => {
    // Pausar, reanudar o reintentar limpia el aviso y el error de la orden anterior antes de enviar la nueva.
    setPendingAction(action);
    setActionFailed(false);
    setControlPending(false);
    ordenPendienteDesde.current = null;
    try {
      const response = await fetch(`/api/history/control${query}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action }),
        cache: "no-store",
        credentials: "same-origin",
      });
      const body: unknown = response.ok ? await response.json() : null;
      const parsed = body === null ? null : HistoryProgress.safeParse(body);
      if (parsed?.success) {
        setProgress(parsed.data);
        setControlPending(response.status === 202);
        ordenPendienteDesde.current = response.status === 202 ? parsed.data.updatedAt : null;
      } else {
        setActionFailed(true);
      }
    } catch {
      setActionFailed(true);
    } finally {
      setPendingAction(null);
    }
  };

  if (progress === null) {
    return (
      <section aria-labelledby={titleId} className="space-y-2 rounded-lg border border-border p-4">
        <h3 id={titleId} className="text-sm font-semibold">{strings.history.panel.title}</h3>
        {loadFailed ? (
          <Alert variant="destructive">
            <AlertDescription>{strings.history.panel.loadError}</AlertDescription>
          </Alert>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">{strings.history.panel.loading}</p>
        )}
      </section>
    );
  }

  const badge = historyStateBadge(progress.state);
  const percent = historyPercent(progress);
  const controls = historyControlAvailability(progress);
  const busy = pendingAction !== null;
  const hasMenu = controls.pause || controls.resume || controls.retryFailed;
  const stats: Array<{ label: string; value: number }> = [
    { label: strings.history.panel.messages, value: progress.messagesImported },
    { label: strings.history.panel.mediaSaved, value: progress.mediaUploaded },
    { label: strings.history.panel.mediaUnavailable, value: progress.mediaUnavailable },
    { label: strings.history.panel.queued, value: progress.queuePending },
    { label: strings.history.panel.failed, value: progress.queueDead },
  ];

  return (
    <section aria-labelledby={titleId} className="space-y-3 rounded-lg border border-border p-4" data-testid="history-import-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 id={titleId} className="text-sm font-semibold">{strings.history.panel.title}</h3>
          <Badge variant={badge.variant} data-state={progress.state}>{badge.label}</Badge>
        </div>
        {controls.resume ? (
          <Button size="sm" onClick={() => void runAction("resume")} disabled={busy}>
            {strings.history.panel.resumeNow}
          </Button>
        ) : null}
        {hasMenu ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" disabled={busy}>
                <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                {strings.history.panel.moreOptions}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {controls.pause ? (
                <DropdownMenuItem onSelect={() => void runAction("pause")}>{strings.history.panel.pause}</DropdownMenuItem>
              ) : null}
              {controls.resume ? (
                <DropdownMenuItem onSelect={() => void runAction("resume")}>{strings.history.panel.resume}</DropdownMenuItem>
              ) : null}
              {controls.retryFailed ? (
                <DropdownMenuItem onSelect={() => void runAction("retry_failed")}>{strings.history.panel.retryFailed}</DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>

      <div className="flex items-center gap-3">
        <Progress value={percent} max={100} aria-label={strings.history.panel.progressLabel} className="h-2 flex-1" />
        <p className="shrink-0 text-sm tabular-nums" aria-live="polite">
          <span className="font-medium">{percent} %</span>{" "}
          <span className="text-muted-foreground">
            {strings.history.panel.chats}: {progress.chatsComplete} / {progress.chatsTotal}
          </span>
        </p>
      </div>

      <details className="text-sm">
        <summary className="cursor-pointer text-muted-foreground">{strings.history.panel.details}</summary>
        <div className="mt-3 space-y-3">
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            {stats.map((stat) => (
              <div key={stat.label} className="space-y-0.5">
                <dt className="text-xs text-muted-foreground">{stat.label}</dt>
                <dd className="font-semibold tabular-nums">{stat.value}</dd>
              </div>
            ))}
          </dl>
          <p className="text-xs text-muted-foreground">{strings.history.panel.explainer}</p>
        </div>
      </details>

      {controls.resume ? <p className="text-sm text-muted-foreground">{strings.history.panel.pausedHint}</p> : null}
      {controlPending ? (
        <Alert variant="info">
          <AlertDescription>{strings.history.panel.pendingControl}</AlertDescription>
        </Alert>
      ) : null}
      {actionFailed && (
        <Alert variant="destructive">
          <AlertTitle>{strings.history.panel.actionError}</AlertTitle>
        </Alert>
      )}
      {loadFailed && (
        <p role="status" className="text-xs text-muted-foreground">{strings.history.panel.loadError}</p>
      )}
    </section>
  );
}
