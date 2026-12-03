import { redirect } from "next/navigation";
import { adminGate } from "@/lib/secrets/admin";
import { isLiveContainer } from "@/lib/runtime";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ErrorState, PageHeader } from "@/components/ui/index";
import { Separator } from "@/components/ui/separator";
import { strings } from "@/lib/strings";
import { HistoryImportPanel } from "@/components/history/history-import-panel";
import { WhatsAppWizard } from "./whatsapp-wizard";
import { readPairingView } from "./pairing";
import { readSyncRecord } from "./sync";
import { gatewayIsOnline, minutesSince } from "./sync-policy";
import { wizardStepOf } from "./wizard-step";

/**
 * /canales: WhatsApp (QR) como asistente de tres pasos (1.5) y tarjetas secundarias para Cloud API e
 * Instagram. Solo `admin:manage`.
 */
export const dynamic = "force-dynamic";

const QR_EXPIRY_SECONDS = 120;

function syncAgeText(at: string, now: Date): string {
  const minutes = minutesSince(at, now);
  return minutes < 1 ? strings.sources.age.now : strings.sources.age.minutes.replace("{n}", String(minutes));
}

export default async function CanalesPage() {
  const gate = await adminGate();
  if (gate.kind === "anonymous") redirect("/acceso?next=/canales");
  // Sin permiso: redirige a la bandeja (antes servía 200 con un aviso; notFound() en streaming tampoco fija el 404).
  if (gate.kind === "forbidden") redirect("/inbox");
  if (gate.kind === "unavailable") {
    // Cada página tiene un único h1 también en el estado de aviso (A11Y-05).
    return (
      <div className="space-y-6">
        <PageHeader title={strings.canales.title} />
        <ErrorState title={gate.reason} />
      </div>
    );
  }

  const instance = gate.container.instance;
  const organizationId = gate.session.organizationId;
  const channels = await instance.channelsOf(organizationId);
  const baileys = channels.find((c) => c.provider === "baileys-gateway") ?? null;
  const cloud = channels.find((c) => c.provider === "cloud-api") ?? null;

  const live = isLiveContainer(gate.container);
  const now = new Date();
  const gatewayRow = baileys && live ? await gate.container.gateways.findByChannel(organizationId, baileys.id) : null;
  const hasHeartbeat = gatewayRow?.lastHeartbeatAt != null;
  const online = gatewayRow ? gatewayIsOnline(gatewayRow, now) : false;
  const step = wizardStepOf({ hasChannel: baileys !== null, hasHeartbeat, online });

  const latestQr = baileys && live && gatewayRow ? await gate.container.gateways.latestQr(organizationId, baileys.id) : null;
  const qrAgeSeconds = latestQr ? Math.floor((now.getTime() - latestQr.occurredAt.getTime()) / 1000) : null;
  const pairing = gatewayRow ? await readPairingView(instance, gatewayRow.id, now) : { kind: "none" as const };
  const sync = baileys ? await readSyncRecord(instance, baileys.id) : null;
  const healthEvents = baileys ? await instance.channelHealthEvents(organizationId, baileys.id, 5) : [];

  const syncText = sync ? `${sync.ok ? strings.sources.sync.done : strings.sources.sync.failed} · ${syncAgeText(sync.at, now)}` : null;

  return (
    <div className="space-y-6">
      <PageHeader title={strings.canales.title} description={strings.canales.subtitle} />
      <Separator />

      <section aria-labelledby="h-baileys">
        <Card className="border border-border">
          <CardHeader className="flex flex-row items-center justify-between gap-4">
            <div>
              <CardTitle className="text-lg">{strings.canales.baileys.title}</CardTitle>
              <p className="text-sm text-muted-foreground">{strings.canales.baileys.subtitle}</p>
            </div>
          </CardHeader>
          <CardContent className="space-y-6">
            <WhatsAppWizard
              channelId={baileys?.id ?? null}
              gateway={gatewayRow ? {
                status: gatewayRow.status,
                version: gatewayRow.version ?? null,
                lastHeartbeatText: gatewayRow.lastHeartbeatAt ? gatewayRow.lastHeartbeatAt.toLocaleString() : null,
              } : null}
              step={step}
              pairing={pairing}
              pairingExpiresText={pairing.kind === "pending" ? new Date(pairing.expiresAt).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" }) : null}
              qr={latestQr ? { qr: latestQr.qr, occurredAt: latestQr.occurredAt, expired: (qrAgeSeconds ?? 0) > QR_EXPIRY_SECONDS, ageSeconds: qrAgeSeconds } : null}
              lastSyncText={syncText}
              lastSyncOk={sync ? sync.ok : null}
              historyPanel={baileys && gatewayRow ? <HistoryImportPanel channelId={baileys.id} /> : null}
            />
            {baileys ? (
              <details className="border-t border-border pt-4">
                <summary className="cursor-pointer text-sm font-medium">{strings.canales.events.title}</summary>
                {healthEvents.length === 0 ? (
                  <p className="mt-2 text-sm text-muted-foreground">{strings.canales.events.noEvents}</p>
                ) : (
                  <ul className="mt-2 space-y-1 text-sm">
                    {healthEvents.map((event) => (
                      <li key={event.id} className="flex justify-between">
                        <span className="text-muted-foreground">{event.occurredAt.toLocaleString()}</span>
                        <span>{event.kind}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </details>
            ) : null}
          </CardContent>
        </Card>
      </section>

      {/* Tarjetas secundarias colapsables */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <details className="group">
          <summary className="list-none cursor-pointer flex items-center justify-between gap-2 p-3 rounded-lg border border-border hover:bg-accent transition-colors font-medium">
            <span>{strings.canales.cloud.title}</span>
            <span className="text-xs">{cloud ? strings.canales.baileys.status.online : strings.canales.baileys.status.offline}</span>
          </summary>
          <Card className="mt-2 border border-border">
            <CardContent className="p-4 space-y-3">
              {cloud ? (
                <p className="text-sm">{cloud.displayName}</p>
              ) : (
                <p className="text-sm text-muted-foreground">{strings.canales.cloud.noChannel}</p>
              )}
              <Badge variant="outline">{strings.common.comingSoon}</Badge>
            </CardContent>
          </Card>
        </details>

        <details className="group">
          <summary className="list-none cursor-pointer flex items-center gap-2 p-3 rounded-lg border border-border hover:bg-accent transition-colors font-medium">
            <span>{strings.canales.instagram.title}</span>
          </summary>
          <Card className="mt-2 border border-border">
            <CardContent className="p-4">
              <p className="text-sm text-muted-foreground">{strings.canales.instagram.comingSoon}</p>
            </CardContent>
          </Card>
        </details>
      </section>
    </div>
  );
}
