"use client";

import { startTransition, useActionState, useCallback, useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { strings } from "@/lib/strings";
import { SyncRowControl } from "@/app/sources/sync-controls";
import { connectGatewayAction, reiniciarWhatsAppAction } from "./actions";
import { GatewayMenu } from "./gateway-controles";
import { VistaBadge } from "./gateway-status-badge";
import { DispositivosPendientes } from "./dispositivos-pendientes";
import { QrDisplay } from "./qr-display";
import { INITIAL_CONNECT_STATE, INITIAL_CONTROL_STATE } from "./state";
import type { EstadoDelCanal } from "./estado-canal";
import { vistaDeTarjeta, vistaMuestraSincronizacion, type DispositivoPendiente, type VistaTarjeta } from "./tarjeta-estado";

const T = strings.canales.baileys.tarjeta;
const SYNC = strings.canales.sync;
/** Refresca la vista del servidor mientras no está conectada: detecta equipos pendientes, latido y código. */
const REFRESH_MS = 5000;

export interface TarjetaWhatsAppProps {
  channelId: string | null;
  /** Estado único del canal (estadoDelCanal). La vista de la tarjeta sale de aquí y de `pendientes`. */
  decision: EstadoDelCanal;
  pendientes: ReadonlyArray<DispositivoPendiente>;
  qr: { qr: string; occurredAt: Date; expired: boolean; ageSeconds: number | null } | null;
  /** Sincronización del canal: texto de "hace X" (null si nunca) y si la última fue correcta. */
  sync: { tiempo: string | null; ok: boolean | null };
  /** Lista de actividad ya renderizada en el servidor (para el menú "⋯"). */
  actividad: ReactNode;
  /** Sí si la app puede arrancar el gateway (lanzador con MCG_REPO_DIR). Sin lanzador no hay arranque automático. */
  lanzador: boolean;
  /** Historial de mensajes (panel de importación), plegado dentro de la tarjeta. */
  historial: ReactNode;
}

/** Texto de "Sincronizado hace X", o de "Todavía no sincronizado" si no hay registro. */
function lineaSincronizacion(sync: TarjetaWhatsAppProps["sync"]): string {
  if (sync.tiempo === null) return SYNC.nunca;
  return sync.ok === false ? SYNC.failed : SYNC.sincronizado.replace("{tiempo}", sync.tiempo);
}

/**
 * Arranque automático al abrir la tarjeta sin conexión: lanza el gateway con la app (sin comandos) y el QR
 * aparece en la misma tarjeta cuando el gateway lo emite. Se dispara una sola vez por carga de la tarjeta.
 */
function ArranqueAutomatico() {
  const router = useRouter();
  const [state, action, pending] = useActionState(connectGatewayAction, INITIAL_CONNECT_STATE);
  const disparado = useRef(false);
  useEffect(() => {
    if (disparado.current) return;
    disparado.current = true;
    startTransition(() => action(new FormData()));
  }, [action]);
  useEffect(() => {
    if (state.ok === true) router.refresh();
  }, [state, router]);
  if (pending) return <p role="status" className="text-sm text-muted-foreground">{T.arrancando}</p>;
  if (state.ok === false && state.error) return <p role="alert" className="text-sm text-destructive">{state.error}</p>;
  return null;
}

/** Reinicia el gateway (servicio systemd si está instalado; si no, el camino antiguo de Reiniciar). */
function ReiniciarBoton({ label }: { label: string }) {
  const router = useRouter();
  const [state, action, pending] = useActionState(reiniciarWhatsAppAction, INITIAL_CONTROL_STATE);
  useEffect(() => {
    if (state.accion) router.refresh();
  }, [state, router]);
  return (
    <form action={action} className="space-y-2">
      <Button type="submit" variant="outline" disabled={pending}>
        {pending ? <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
        {label}
      </Button>
      {state.ok === false && state.error ? (
        <p role="alert" className="text-sm text-destructive">{state.error}</p>
      ) : null}
    </form>
  );
}

/** Actualiza la vista del servidor (nuevo código, equipos pendientes). */
function ActualizarBoton() {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const refresh = useCallback(() => startRefresh(() => router.refresh()), [router]);
  return (
    <Button type="button" variant="outline" size="sm" onClick={refresh} disabled={refreshing}>
      <RefreshCw className={refreshing ? "h-4 w-4 animate-spin" : "h-4 w-4"} aria-hidden="true" />
      {refreshing ? T.escanear.actualizando : T.escanear.nuevo}
    </Button>
  );
}

/**
 * Tarjeta de WhatsApp. Una vista a la vez (tarjeta-estado.ts): Sin conectar, Esperando aprobación, Escanear el
 * código, Conectado o Necesita atención. El flujo avanza solo: la página se relee mientras no está conectado.
 */
export function TarjetaWhatsApp(props: TarjetaWhatsAppProps) {
  const router = useRouter();
  const vista: VistaTarjeta = vistaDeTarjeta(props.decision, props.pendientes);

  useEffect(() => {
    if (vista === "conectado") return;
    const timer = setInterval(() => router.refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [vista, router]);

  const pendienteTexto = props.pendientes.length > 0 ? T.aprobacion.pendientes : null;

  return (
    <section aria-labelledby="tarjeta-whatsapp" className="space-y-4 rounded-lg border border-border bg-card p-5 text-card-foreground">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 id="tarjeta-whatsapp" className="text-lg font-semibold">{strings.canales.baileys.title}</h2>
          <p className="text-sm text-muted-foreground">{strings.canales.baileys.subtitle}</p>
        </div>
        <div className="flex items-center gap-2">
          <VistaBadge vista={vista} />
          {props.channelId ? <GatewayMenu actividad={props.actividad} /> : null}
        </div>
      </div>

      {vista === "sin_conectar" ? (
        <div className="space-y-3">
          <p className="text-sm">{T.sinConectar.texto}</p>
          {props.lanzador ? <ArranqueAutomatico /> : <p className="text-sm text-muted-foreground">{T.sinConectar.instalacion}</p>}
        </div>
      ) : null}

      {vista === "aprobacion" ? (
        <div className="space-y-4">
          {pendienteTexto ? (
            <>
              <p className="text-sm">{pendienteTexto}</p>
              <DispositivosPendientes pendientes={props.pendientes} />
            </>
          ) : (
            <p className="text-sm">{T.aprobacion.sinPendientes}</p>
          )}
        </div>
      ) : null}

      {vista === "escanear" && props.qr ? (
        <div className="space-y-4">
          <QrDisplay qr={props.qr.qr} occurredAt={props.qr.occurredAt} expired={props.qr.expired} ageSeconds={props.qr.ageSeconds} />
          <ActualizarBoton />
        </div>
      ) : null}

      {vista === "atencion" ? (
        <div className="space-y-4">
          <Alert variant="warning">
            <AlertTitle>{T.etiqueta.atencion}</AlertTitle>
            <AlertDescription>{props.decision.motivo === "bloqueo_sospechado" ? T.atencion.bloqueo : T.atencion.texto}</AlertDescription>
          </Alert>
          <ReiniciarBoton label={T.atencion.accion} />
        </div>
      ) : null}

      {vistaMuestraSincronizacion(vista) ? (
        <div className="space-y-3">
          <p className="text-sm">{T.conectado.texto}</p>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className={props.sync.ok === false ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>
              {lineaSincronizacion(props.sync)}
            </p>
            {props.channelId ? <SyncRowControl channelId={props.channelId} /> : null}
          </div>
        </div>
      ) : null}

      {props.channelId ? (
        <details className="border-t border-border pt-3">
          <summary className="cursor-pointer text-sm font-medium">{T.conectado.historial}</summary>
          <div className="mt-3">{props.historial}</div>
        </details>
      ) : null}
    </section>
  );
}
