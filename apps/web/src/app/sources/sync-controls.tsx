"use client";

import { useActionState, useId } from "react";
import { Check, RefreshCw, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { strings } from "@/lib/strings";
import { syncAllAction, syncChannelAction } from "./actions";
import { INITIAL_SYNC_STATE, type SyncState } from "./state";

const SYNC = strings.canales.sync;

/** Motivo de la última petición: el código del servidor si lo hay; si no, un error de la petición sin causa inventada. */
function reasonText(state: SyncState): string {
  if (state.reason && state.reason !== "generic") return SYNC.reason[state.reason];
  return SYNC.errorPeticion;
}

function allResultText(state: SyncState): string {
  if (state.total === 0) return SYNC.noChannel;
  if (state.total === undefined) return SYNC.errorPeticion;
  const summary = SYNC.allResult.replace("{ok}", String(state.ok ?? 0)).replace("{total}", String(state.total));
  return state.status === "ok" ? summary : `${summary} ${SYNC.allError}`;
}

/** Sincronizar un canal (dentro de su tarjeta). Estados: en curso, listo, error con reintento. */
export function SyncRowControl({ channelId }: { channelId: string }) {
  const [state, action, pending] = useActionState(syncChannelAction, INITIAL_SYNC_STATE);
  return (
    <form action={action} className="flex flex-col items-start gap-1">
      <input type="hidden" name="channelId" value={channelId} />
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" variant="outline" disabled={pending}>
          <RefreshCw className={pending ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} aria-hidden="true" />
          {pending ? SYNC.syncing : state.status === "error" ? SYNC.retry : SYNC.now}
        </Button>
        {!pending && state.status === "ok" ? (
          <span role="status" className="inline-flex items-center gap-1 text-xs text-success">
            <Check className="h-3.5 w-3.5" aria-hidden="true" />
            {SYNC.done}
          </span>
        ) : null}
      </div>
      {!pending && state.status === "error" ? (
        <span role="alert" className="inline-flex items-center gap-1 text-xs text-destructive">
          <TriangleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {reasonText(state)}
        </span>
      ) : null}
    </form>
  );
}

/** Sincronizar todos los canales de la organización. Solo se muestra con más de un canal. */
export function SyncAllControl({ disabled }: { disabled: boolean }) {
  const [state, action, pending] = useActionState(syncAllAction, INITIAL_SYNC_STATE);
  const hintId = useId();
  return (
    <form action={action} className="flex flex-col items-end gap-1">
      <Button type="submit" disabled={disabled || pending} aria-describedby={disabled ? hintId : undefined}>
        <RefreshCw className={pending ? "h-4 w-4 animate-spin" : "h-4 w-4"} aria-hidden="true" />
        {pending ? SYNC.syncing : SYNC.all}
      </Button>
      {disabled ? (
        <span id={hintId} className="text-xs text-muted-foreground">
          {SYNC.noChannel}
        </span>
      ) : null}
      {!pending && state.status !== "idle" ? (
        <span role={state.status === "error" ? "alert" : "status"} className={state.status === "error" ? "text-xs text-destructive" : "text-xs text-success"}>
          {allResultText(state)}
        </span>
      ) : null}
    </form>
  );
}
