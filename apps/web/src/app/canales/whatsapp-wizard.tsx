"use client";

import { useActionState, useCallback, useEffect, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { CircleCheck, RefreshCw } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { strings } from "@/lib/strings";
import { cn } from "@/lib/utils";
import { GatewayStatusBadge } from "./gateway-status-badge";
import { QrDisplay } from "./qr-display";
import { regeneratePairingAction } from "./actions";
import { CommandBlock } from "./command-block";
import { BaileysGatewayForm } from "./forms";
import { GATEWAY_START_COMMAND } from "./pairing-code";
import { INITIAL_BAILEYS_STATE } from "./state";
import type { WizardStep } from "./wizard-step";
import type { PairingView } from "./pairing-code";

const W = strings.canales.baileys.wizard;
const STEPS: WizardStep[] = ["connect", "scan", "done"];
/** Refresca la vista del servidor mientras el asistente no ha terminado: así detecta el latido y el QR. */
const REFRESH_MS = 5000;

export interface WizardProps {
  channelId: string | null;
  gateway: { status: string; version: string | null; lastHeartbeatText: string | null } | null;
  step: WizardStep;
  pairing: PairingView;
  pairingExpiresText: string | null;
  qr: { qr: string; occurredAt: Date; expired: boolean; ageSeconds: number | null } | null;
  lastSyncText: string | null;
  lastSyncOk: boolean | null;
  historyPanel: ReactNode;
}

interface Issued {
  command: string;
  expiresAt: string;
}

function expiresLabel(iso: string): string {
  const time = new Date(iso).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
  return W.expiresAt.replace("{time}", time);
}

/** Indicador de pasos: el paso actual se marca con aria-current y el texto, no solo con color. */
function Stepper({ current }: { current: WizardStep }) {
  const currentIndex = STEPS.indexOf(current);
  return (
    <ol aria-label={W.stepsLabel} className="flex flex-wrap gap-2 text-sm">
      {STEPS.map((step, index) => {
        const done = index < currentIndex;
        const active = index === currentIndex;
        return (
          <li
            key={step}
            aria-current={active ? "step" : undefined}
            className={cn(
              "flex items-center gap-2 rounded-full border px-3 py-1",
              active && "border-info/40 bg-info/10 font-medium text-info",
              done && "border-success/40 bg-success/10 text-success",
              !active && !done && "border-border text-muted-foreground",
            )}
          >
            {done ? <CircleCheck className="h-3.5 w-3.5" aria-hidden="true" /> : <span aria-hidden="true">{index + 1}</span>}
            {W.steps[step]}
          </li>
        );
      })}
    </ol>
  );
}

/** Genera un comando nuevo para el gateway del canal. Sustituye al anterior (token nuevo). */
function RegenerateButton({ channelId, onIssued, label, variant }: { channelId: string; onIssued: (issued: Issued) => void; label: string; variant?: "default" | "outline" }) {
  const [state, action, pending] = useActionState(regeneratePairingAction, INITIAL_BAILEYS_STATE);
  useEffect(() => {
    if (state.ok && state.command && state.expiresAt) onIssued({ command: state.command, expiresAt: state.expiresAt });
  }, [state, onIssued]);
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="channelId" value={channelId} />
      <Button type="submit" variant={variant ?? "default"} disabled={pending}>
        {pending ? W.regenerating : label}
      </Button>
      {state.ok === false && state.error ? (
        <p role="alert" className="text-sm text-destructive">{state.error}</p>
      ) : null}
    </form>
  );
}

function ConnectStep({
  channelId,
  gateway,
  pairing,
  pairingExpiresText,
  issued,
  onIssued,
}: {
  channelId: string | null;
  gateway: WizardProps["gateway"];
  pairing: PairingView;
  pairingExpiresText: string | null;
  issued: Issued | null;
  onIssued: (issued: Issued) => void;
}) {
  if (channelId === null) {
    return (
      <div className="space-y-4">
        <p className="text-sm">{W.connectIntro}</p>
        <BaileysGatewayForm onIssued={onIssued} />
        {issued ? <CommandBlock label={W.commandLabel} command={issued.command} expiresText={expiresLabel(issued.expiresAt)} /> : null}
      </div>
    );
  }

  // Gateway dado de alta pero sin latido: aquí se muestra el comando y su estado.
  return (
    <div className="space-y-4">
      <p className="text-sm">{W.connectIntro}</p>
      {issued ? (
        <>
          <CommandBlock label={W.commandLabel} command={issued.command} expiresText={expiresLabel(issued.expiresAt)} />
          <p className="text-sm text-muted-foreground">{W.waitingHeartbeat}</p>
          <p className="text-xs text-muted-foreground">{W.pendingNote}</p>
        </>
      ) : pairing.kind === "pending" ? (
        <Alert variant="info">
          <AlertTitle>{W.pendingTitle}</AlertTitle>
          <AlertDescription>
            {pairingExpiresText ? `${pairingExpiresText}. ` : ""}
            {W.pendingNote}
          </AlertDescription>
        </Alert>
      ) : pairing.kind === "expired" ? (
        <Alert variant="destructive">
          <AlertTitle>{W.expired.title}</AlertTitle>
          <AlertDescription>{W.expired.body}</AlertDescription>
        </Alert>
      ) : pairing.kind === "used" ? (
        <Alert variant="warning">
          <AlertTitle>{W.used.title}</AlertTitle>
          <AlertDescription>{W.used.body}</AlertDescription>
        </Alert>
      ) : (
        <p className="text-sm text-muted-foreground">{W.none}</p>
      )}
      {pairing.kind === "used" && !issued ? (
        <CommandBlock label={W.used.startLabel} command={GATEWAY_START_COMMAND} />
      ) : null}
      {!issued || pairing.kind === "used" || pairing.kind === "pending" ? (
        <div className="space-y-2">
          {pairing.kind === "used" ? <p className="text-xs text-muted-foreground">{W.used.fallback}</p> : null}
          <RegenerateButton
            channelId={channelId}
            onIssued={onIssued}
            label={pairing.kind === "none" ? W.generate : W.regenerate}
            variant={pairing.kind === "none" ? "default" : "outline"}
          />
        </div>
      ) : null}
    </div>
  );
}

function ScanStep({ gateway, qr }: { gateway: NonNullable<WizardProps["gateway"]>; qr: WizardProps["qr"] }) {
  const needsRefresh = qr === null || qr.expired;
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const refresh = useCallback(() => startRefresh(() => router.refresh()), [router]);
  return (
    <div className="space-y-4">
      <p className="text-sm">{W.scanIntro}</p>
      {qr ? (
        <QrDisplay qr={qr.qr} occurredAt={qr.occurredAt} expired={qr.expired} ageSeconds={qr.ageSeconds} gatewayStatus={gateway.status} />
      ) : (
        <Alert variant="info">
          <AlertTitle>{W.waitingQr}</AlertTitle>
        </Alert>
      )}
      {!qr ? (
        <Alert variant="warning">
          <AlertTitle>{W.offline.title}</AlertTitle>
          <AlertDescription>{W.offline.body}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant={needsRefresh ? "default" : "outline"} onClick={refresh} disabled={refreshing}>
          <RefreshCw className={refreshing ? "h-4 w-4 animate-spin" : "h-4 w-4"} aria-hidden="true" />
          {refreshing ? W.refreshing : W.refreshQr}
        </Button>
        <span className="text-xs text-muted-foreground">{W.refreshHint}</span>
      </div>
      {!qr ? <CommandBlock label={W.used.startLabel} command={GATEWAY_START_COMMAND} /> : null}
    </div>
  );
}

function DoneStep({ gateway, lastSyncText, lastSyncOk }: { gateway: NonNullable<WizardProps["gateway"]>; lastSyncText: string | null; lastSyncOk: boolean | null }) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">{W.doneTitle}</h3>
        <GatewayStatusBadge status={gateway.status} />
      </div>
      <p className="text-sm">{W.doneBody}</p>
      <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-xs text-muted-foreground">{W.summary.heartbeat}</dt>
          <dd>{gateway.lastHeartbeatText ?? strings.common.emptyValue}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{W.summary.version}</dt>
          <dd>{gateway.version ?? strings.common.emptyValue}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{W.summary.sync}</dt>
          <dd className={lastSyncOk === false ? "text-destructive" : undefined}>{lastSyncText ?? strings.common.emptyValue}</dd>
        </div>
      </dl>
    </div>
  );
}

/**
 * Alta de WhatsApp como asistente de tres pasos (1.5): Conectar, Escanear QR y Listo. Los errores del
 * asistente tienen su acción (1.6): comando caducado, gateway no detectado o QR caducado.
 */
export function WhatsAppWizard(props: WizardProps) {
  const router = useRouter();
  const [issued, setIssued] = useState<Issued | null>(null);
  const { step, channelId, gateway } = props;

  // Mientras no está terminado, relee el estado del servidor para detectar latido y QR sin recargar.
  useEffect(() => {
    if (step === "done") return;
    const timer = setInterval(() => router.refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [step, router]);

  return (
    <div className="space-y-5">
      <Stepper current={step} />
      {step === "connect" ? (
        <section aria-labelledby="wizard-connect" className="space-y-3">
          <h3 id="wizard-connect" className="text-sm font-semibold">{W.connectTitle}</h3>
          <ConnectStep
            channelId={channelId}
            gateway={gateway}
            pairing={props.pairing}
            pairingExpiresText={props.pairingExpiresText}
            issued={issued}
            onIssued={setIssued}
          />
        </section>
      ) : null}
      {step === "scan" && channelId && gateway ? (
        <section aria-labelledby="wizard-scan" className="space-y-3">
          <h3 id="wizard-scan" className="text-sm font-semibold">{W.scanTitle}</h3>
          <ScanStep gateway={gateway} qr={props.qr} />
        </section>
      ) : null}
      {step === "done" && gateway ? <DoneStep gateway={gateway} lastSyncText={props.lastSyncText} lastSyncOk={props.lastSyncOk} /> : null}
      {channelId ? props.historyPanel : null}
      {step === "done" ? (
        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground">{W.startAgain}</summary>
          <div className="mt-2">
            <CommandBlock label={W.used.startLabel} command={GATEWAY_START_COMMAND} />
          </div>
        </details>
      ) : null}
    </div>
  );
}
