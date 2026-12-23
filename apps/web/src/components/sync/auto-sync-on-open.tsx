"use client";

import { useEffect, useState } from "react";
import { autoSyncIfStaleAction } from "@/app/sources/actions";
import { strings } from "@/lib/strings";

const AUTO = strings.sync.auto;

/** Guarda por carga de página: aunque el shell se vuelva a montar, solo se dispara una vez por carga. */
let startedThisLoad = false;

const DONE_VISIBLE_MS = 4000;

/**
 * Sincronización al abrir la app (1.3). Dispara la comprobación una vez por carga; el servidor decide
 * si hay que sincronizar (umbral de 15 min). Indicador discreto; sin acción manual en el caso normal.
 */
export function AutoSyncOnOpen() {
  const [label, setLabel] = useState<string | null>(null);

  useEffect(() => {
    if (startedThisLoad) return;
    startedThisLoad = true;
    // Sin cancelación de la respuesta: con StrictMode el primer efecto se limpia y el segundo no vuelve a llamar.
    let hideTimer: ReturnType<typeof setTimeout> | undefined;
    const hideLater = () => {
      hideTimer = setTimeout(() => setLabel(null), DONE_VISIBLE_MS);
    };
    setLabel(AUTO.running);
    autoSyncIfStaleAction()
      .then((result) => {
        if (result === "ok") {
          setLabel(AUTO.done);
          hideLater();
        } else if (result === "error") {
          // Indicador pasajero: la tarjeta de cada canal muestra su estado real. Un fallo antiguo no se queda fijo.
          setLabel(AUTO.failed);
          hideLater();
        } else {
          setLabel(null);
        }
      })
      .catch(() => {
        setLabel(AUTO.failed);
        hideLater();
      });
    return () => {
      if (hideTimer) clearTimeout(hideTimer);
    };
  }, []);

  if (label === null) return null;
  return (
    <span role="status" className="hidden sm:inline text-xs text-muted-foreground">
      {label}
    </span>
  );
}
