"use client";

import { useEffect, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { strings } from "@/lib/strings";

interface QrDisplayProps {
  qr: string;
  occurredAt: Date;
  expired: boolean;
  ageSeconds: number | null;
  gatewayStatus?: string;
}

const POLL_INTERVAL_MS = 20_000;

export function QrDisplay({ qr, occurredAt, expired, ageSeconds, gatewayStatus }: QrDisplayProps) {
  const [seconds, setSeconds] = useState(ageSeconds ?? 0);
  const [status, setStatus] = useState<{ status: string; detail?: string } | null>(
    gatewayStatus ? { status: gatewayStatus } : null,
  );

  useEffect(() => {
    if (expired || !qr) return;
    const interval = setInterval(() => {
      setSeconds((s) => s + 1);
    }, 1000);
    return () => clearInterval(interval);
  }, [expired, qr]);

  useEffect(() => {
    if (expired || !qr) return;
    if (status?.status === "online") return;

    const interval = setInterval(() => {
      void checkScan();
    }, POLL_INTERVAL_MS);

    return () => clearInterval(interval);
  }, [expired, qr, status?.status]);

  const remaining = Math.max(0, 120 - seconds);
  const isDataUrl = qr.startsWith("data:image");

  async function checkScan() {
    try {
      const res = await fetch("/api/gateway/health", { cache: "no-store", credentials: "include" });
      const json = await res.json().catch(() => ({}));
      if (res.ok) {
        const newStatus = json.status ?? "desconocido";
        setStatus({ status: newStatus, detail: json.lastHeartbeatAt ? `Último latido hace ${json.heartbeatAgeSeconds ?? 0}s` : undefined });
      } else {
        setStatus({ status: "error", detail: json.error ?? `HTTP ${res.status}` });
      }
    } catch {
      setStatus({ status: "error", detail: "No se pudo verificar el estado." });
    }
  }

  const STATUS_LABEL: Record<string, string> = {
    online: strings.canales.baileys.status.online,
    degraded: strings.canales.baileys.status.degraded,
    offline: strings.canales.baileys.status.offline,
    never_connected: strings.canales.baileys.status.never_connected,
    connecting: strings.canales.baileys.status.connecting,
    disconnected: strings.canales.baileys.status.disconnected,
    error: strings.status.error,
    desconocido: strings.status.error,
  };

  const STATUS_VARIANT: Record<string, "default" | "secondary" | "destructive" | "outline"> = {
    online: "secondary",
    degraded: "outline",
    offline: "destructive",
    never_connected: "outline",
    connecting: "outline",
    disconnected: "destructive",
    error: "destructive",
    desconocido: "destructive",
  };

  const currentStatus = status?.status ?? gatewayStatus ?? "desconocido";
  const currentDetail = status?.detail;

  return (
    <Card className="border border-border">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {strings.canales.baileys.qr.title}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-col items-center justify-center gap-4">
          <div className="flex flex-col items-center justify-center gap-2">
            <Badge variant={STATUS_VARIANT[currentStatus] ?? "outline"}>
              {STATUS_LABEL[currentStatus] ?? currentStatus}
            </Badge>
            {currentDetail && (
              <span className="text-xs text-muted-foreground">{currentDetail}</span>
            )}
          </div>

          <div
            className="w-full max-w-xs bg-background border border-border p-4 rounded-lg"
            aria-label="Código QR de vinculación"
          >
            {isDataUrl ? (
              <img src={qr} alt="Código QR de WhatsApp" className="w-48 h-48 mx-auto block" />
            ) : (
              <pre className="font-mono text-sm break-all text-center leading-none mx-auto max-w-xs">
                {qr}
              </pre>
            )}
          </div>

          <p className="text-sm text-muted-foreground text-center">{strings.canales.baileys.qr.instruction}</p>
          <div className="flex items-center justify-center gap-2">
            <span
              className={`text-sm font-medium ${remaining === 0 || expired ? "text-destructive" : "text-muted-foreground"}`}
            >
              {strings.canales.baileys.qr.expiresIn.replace("{seconds}", String(remaining))}
            </span>
            {expired && (
              <span className="text-xs text-destructive">{strings.canales.baileys.qr.expired}</span>
            )}
          </div>
        </div>

        {expired ? (
          <Alert variant="destructive">
            <AlertTitle>{strings.canales.baileys.qr.expired}</AlertTitle>
            <AlertDescription>{strings.canales.baileys.qr.noQr}</AlertDescription>
          </Alert>
        ) : null}
      </CardContent>
    </Card>
  );
}
