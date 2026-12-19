"use client";

import { useEffect, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { strings } from "@/lib/strings";

const QR = strings.canales.baileys.qr;
const T = strings.canales.baileys.tarjeta.escanear;

interface QrDisplayProps {
  qr: string;
  occurredAt: Date;
  expired: boolean;
  ageSeconds: number | null;
}

const POLL_INTERVAL_MS = 20_000;
/** Un código caduca a los 2 minutos (QR_EXPIRY_MS en estado-canal-lectura.ts). */
const CADUCIDAD_S = 120;

/**
 * Código para vincular WhatsApp, dentro de la tarjeta. El cuenta atrás es informativo: la página relee el
 * código más reciente cada pocos segundos. Sondea el escaneo; el estado que se muestra lo da la página.
 */
export function QrDisplay({ qr, expired, ageSeconds }: QrDisplayProps) {
  const [seconds, setSeconds] = useState(ageSeconds ?? 0);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    if (expired) return;
    const interval = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(interval);
  }, [expired]);

  useEffect(() => {
    if (expired || status === "online") return;
    const interval = setInterval(() => {
      void checkScan();
    }, POLL_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [expired, status]);

  const remaining = Math.max(0, CADUCIDAD_S - seconds);
  const isDataUrl = qr.startsWith("data:image");

  async function checkScan() {
    try {
      const res = await fetch("/api/gateway/health", { cache: "no-store", credentials: "include" });
      const json = await res.json().catch(() => ({}));
      setStatus(res.ok ? (json.status ?? "unknown") : "error");
    } catch {
      setStatus("error");
    }
  }

  return (
    <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-start">
      <div className="rounded-lg border border-border bg-background p-3" role="group" aria-label={QR.cardLabel}>
        {isDataUrl ? (
          <img src={qr} alt={QR.imageAlt} className="mx-auto block h-48 w-48" />
        ) : (
          <pre className="mx-auto max-w-xs break-all text-center font-mono text-sm leading-none">{qr}</pre>
        )}
      </div>
      <div className="space-y-2 text-sm">
        <p>{T.texto}</p>
        <p className={remaining === 0 || expired ? "text-destructive" : "text-muted-foreground"} aria-live="off">
          {QR.expiresIn.replace("{seconds}", String(remaining))}
        </p>
        <p className="text-xs text-muted-foreground">{T.cambia}</p>
        {expired ? (
          <Alert variant="destructive">
            <AlertTitle>{QR.expired}</AlertTitle>
            <AlertDescription>{QR.noQr}</AlertDescription>
          </Alert>
        ) : null}
      </div>
    </div>
  );
}
