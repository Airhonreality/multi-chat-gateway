import Link from "next/link";
import { redirect } from "next/navigation";
import { Activity, Plus } from "lucide-react";
import { adminGate } from "@/lib/secrets/admin";
import { strings } from "@/lib/strings";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, PageHeader } from "@/components/ui/index";
import { Separator } from "@/components/ui/separator";
import { GatewayStatusBadge } from "@/app/canales/gateway-status-badge";
import { readSyncRecord } from "@/app/canales/sync";
import { minutesSince, type SyncRecord } from "@/app/canales/sync-policy";
import { isLiveContainer } from "@/lib/runtime";
import { SyncAllControl, SyncRowControl } from "./sync-controls";

/*
 * /sources (1.1): fuentes reales de la organización de la sesión. Hoy son los canales de mensajes
 * (WhatsApp por QR y Cloud API). Las fuentes de catálogo (`data_sources`) no tienen adaptador live
 * todavía, así que no aparecen aquí. Solo `admin:manage`.
 */
export const dynamic = "force-dynamic";

function formatSyncAge(record: SyncRecord | null, now: Date): string {
  if (record === null) return strings.sources.never;
  const minutes = minutesSince(record.at, now);
  if (minutes < 1) return strings.sources.age.now;
  if (minutes < 60) return strings.sources.age.minutes.replace("{n}", String(minutes));
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return strings.sources.age.hours.replace("{n}", String(hours));
  return strings.sources.age.days.replace("{n}", String(Math.floor(hours / 24)));
}

export default async function SourcesPage() {
  const gate = await adminGate();
  if (gate.kind === "anonymous") redirect("/acceso?next=/sources");
  // Sin permiso: redirige a la bandeja (antes servía 200 con un aviso; notFound() en streaming tampoco fija el 404).
  if (gate.kind === "forbidden") redirect("/inbox");
  if (gate.kind === "unavailable") {
    return <ErrorState title={gate.reason} />;
  }

  const instance = gate.container.instance;
  const organizationId = gate.session.organizationId;
  const channels = await instance.channelsOf(organizationId);
  const gateways = isLiveContainer(gate.container) ? gate.container.gateways : null;
  const now = new Date();

  const rows = await Promise.all(
    channels.map(async (channel) => {
      const gatewayRow =
        channel.provider === "baileys-gateway" && gateways ? await gateways.findByChannel(organizationId, channel.id) : null;
      const lastSync = await readSyncRecord(instance, channel.id);
      return { channel, gatewayRow, lastSync };
    }),
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title={strings.sources.title}
        description={strings.sources.subtitle}
        actions={<SyncAllControl disabled={channels.length === 0} />}
      />
      <Separator />

      {rows.length === 0 ? (
        <Card className="border border-border">
          <CardContent>
            <EmptyState
              icon={<Activity className="h-8 w-8" aria-hidden="true" />}
              title={strings.sources.emptyTitle}
              description={strings.sources.emptyDescription}
              action={
                <Button asChild>
                  <Link href="/canales">
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    {strings.sources.emptyAction}
                  </Link>
                </Button>
              }
            />
          </CardContent>
        </Card>
      ) : (
        <Card className="border border-border">
          <CardHeader>
            <CardTitle>{strings.sources.title}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead>
                  <tr>
                    <th scope="col" className="pb-2 font-medium text-muted-foreground">{strings.sources.table.name}</th>
                    <th scope="col" className="pb-2 font-medium text-muted-foreground">{strings.sources.table.type}</th>
                    <th scope="col" className="pb-2 font-medium text-muted-foreground">{strings.sources.table.state}</th>
                    <th scope="col" className="pb-2 font-medium text-muted-foreground">{strings.sources.table.lastSync}</th>
                    <th scope="col" className="pb-2 font-medium text-muted-foreground">{strings.sources.table.actions}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(({ channel, gatewayRow, lastSync }) => (
                    <tr key={channel.id} className="border-b border-border align-top">
                      <td className="p-3 font-medium">{channel.displayName}</td>
                      <td className="p-3">
                        <Badge variant="outline">
                          {channel.provider === "baileys-gateway" ? strings.sources.type.baileys : strings.sources.type.cloud}
                        </Badge>
                      </td>
                      <td className="p-3">
                        {gatewayRow ? (
                          <GatewayStatusBadge status={gatewayRow.status} />
                        ) : (
                          <Badge variant="outline">
                            {strings.sources.channelStatus[channel.status as keyof typeof strings.sources.channelStatus] ?? strings.canales.baileys.status.unknown}
                          </Badge>
                        )}
                      </td>
                      <td className="p-3 whitespace-nowrap">{formatSyncAge(lastSync, now)}</td>
                      <td className="p-3">
                        <SyncRowControl channelId={channel.id} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
