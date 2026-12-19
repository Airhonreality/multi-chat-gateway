"use client";

import { useActionState, useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { EllipsisVertical, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { strings } from "@/lib/strings";
import { detenerWhatsAppAction, reiniciarWhatsAppAction } from "./actions";
import { INITIAL_CONTROL_STATE, type ControlGatewayState } from "./state";

const T = strings.canales.baileys.tarjeta;

/**
 * Menú "⋯" de la tarjeta de WhatsApp: Reiniciar, Desconectar y Actividad. Es un <details> nativo, así que
 * funciona sin JavaScript (las acciones son formularios de servidor). Lo secundario no ocupa la tarjeta.
 */
export function GatewayMenu({ actividad }: { actividad: ReactNode }) {
  const router = useRouter();
  const [reiniciar, accionReiniciar, pendienteReiniciar] = useActionState(reiniciarWhatsAppAction, INITIAL_CONTROL_STATE);
  const [detener, accionDetener, pendienteDetener] = useActionState(detenerWhatsAppAction, INITIAL_CONTROL_STATE);
  const [ultimo, setUltimo] = useState<ControlGatewayState | null>(null);

  useEffect(() => {
    if (!pendienteReiniciar && reiniciar.accion) setUltimo(reiniciar);
  }, [reiniciar, pendienteReiniciar]);
  useEffect(() => {
    if (!pendienteDetener && detener.accion) setUltimo(detener);
  }, [detener, pendienteDetener]);

  // Tras reiniciar o desconectar, relee el estado del servidor para que la tarjeta siga el cambio.
  useEffect(() => {
    if (reiniciar.accion || detener.accion) router.refresh();
  }, [reiniciar, detener, router]);

  const ocupado = pendienteReiniciar || pendienteDetener;
  let mensaje: string | null = pendienteReiniciar ? T.menu.reiniciando : pendienteDetener ? T.menu.desconectando : null;
  let mensajeError = false;
  if (!mensaje && ultimo) {
    if (!ultimo.ok) {
      mensaje = T.menu.fallo;
      mensajeError = true;
    } else if (ultimo.accion === "detener") {
      mensaje = T.menu.desconectado;
    } else {
      mensaje = T.menu.reiniciado;
    }
  }

  return (
    <details className="group relative">
      <summary
        aria-label={T.menu.abrir}
        className="flex h-8 w-8 cursor-pointer list-none items-center justify-center rounded-md border border-border hover:bg-accent [&::-webkit-details-marker]:hidden"
      >
        <EllipsisVertical className="h-4 w-4" aria-hidden="true" />
      </summary>
      <div className="absolute right-0 z-10 mt-2 w-64 space-y-1 rounded-md border border-border bg-popover p-2 shadow-md">
        <form action={accionReiniciar}>
          <Button type="submit" variant="ghost" size="sm" className="w-full justify-start" disabled={ocupado}>
            {pendienteReiniciar ? <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
            {T.menu.reiniciar}
          </Button>
        </form>
        <form action={accionDetener}>
          <Button type="submit" variant="ghost" size="sm" className="w-full justify-start" disabled={ocupado}>
            {pendienteDetener ? <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
            {T.menu.desconectar}
          </Button>
        </form>
        <details className="rounded-md px-2 py-1 text-sm">
          <summary className="cursor-pointer py-1 font-medium">{T.menu.actividad}</summary>
          <div className="mt-1">{actividad}</div>
        </details>
        {mensaje ? (
          <p role={mensajeError ? "alert" : "status"} aria-live="polite" className={mensajeError ? "px-2 text-sm text-destructive" : "px-2 text-sm text-muted-foreground"}>
            {mensaje}
          </p>
        ) : null}
      </div>
    </details>
  );
}
