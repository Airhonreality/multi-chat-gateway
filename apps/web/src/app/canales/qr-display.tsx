"use client";

import { useEffect, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { strings } from "@/lib/strings";
import { GatewayStatusBadge } from "./gateway-status-badge";

const QR = strings.canales.baileys.qr;
const HEALTH = strings.canales.baileys.health;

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
        const newStatus = json.status ?? "unknown";
        setStatus({
          status: newStatus,
          detail: json.lastHeartbeatAt
            ? HEALTH.heartbeatAge.replace("{seconds}", String(json.heartbeatAgeSeconds ?? 0))
            : undefined,
        });
      } else {
        setStatus({ status: "error", detail: json.error ?? `HTTP ${res.status}` });
      }
    } catch {
      setStatus({ status: "error", detail: HEALTH.checkError });
    }
  }

  const currentStatus = status?.status ?? gatewayStatus ?? "unknown";
  const currentDetail = status?.detail;

  return (
    <Card className="border border-border">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">{QR.title}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-col items-center justify-center gap-4">
          <div className="flex flex-col items-center justify-center gap-2">
            <GatewayStatusBadge status={currentStatus} />
            {currentDetail && <span className="text-xs text-muted-foreground">{currentDetail}</span>}
          </div>

          <div className="w-full max-w-xs bg-background border border-border p-4 rounded-lg" role="group" aria-label={QR.cardLabel}>
            {isDataUrl ? (
              <img src={qr} alt={QR.imageAlt} className="w-48 h-48 mx-auto block" />
            ) : (
              <pre className="font-mono text-sm break-all text-center leading-none mx-auto max-w-xs">{qr}</pre>
            )}
          </div>

          <p className="text-sm text-muted-foreground text-center">{QR.instruction}</p>
          <span className={`text-sm font-medium ${remaining === 0 || expired ? "text-destructive" : "text-muted-foreground"}`}>
            {QR.expiresIn.replace("{seconds}", String(remaining))}
          </span>
        </div>

        {expired ? (
          <Alert variant="destructive">
            <AlertTitle>{QR.expired}</AlertTitle>
            <AlertDescription>{QR.noQr}</AlertDescription>
          </Alert>
        ) : null}
      </CardContent>
    </Card>
  );
}
