import { redirect } from "next/navigation";
import { adminGate } from "@/lib/secrets/admin";
import { isLiveContainer } from "@/lib/runtime";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Separator } from "@/components/ui/separator";
import { Button } from "@/components/ui/button";
import { strings } from "@/lib/strings";
import { BaileysGatewayForm } from "./forms";
import { QrDisplay } from "./qr-display";

/**
 * /canales (rediseño): WhatsApp Baileys como opción principal (tarjeta grande).
 * Flujo: entrar → crear gateway → generar QR → escanear → conectado.
 * Tarjetas secundarias colapsables: WhatsApp Cloud API, Instagram (próximamente).
 * Solo `admin:manage`.
 */
export const dynamic = "force-dynamic";

export default async function CanalesPage() {
  const gate = await adminGate();
  if (gate.kind === "anonymous") redirect("/acceso?next=/canales");
  if (gate.kind === "forbidden") {
    return <Alert variant="destructive">{strings.canales.error.noPermission}</Alert>;
  }
  if (gate.kind === "unavailable") {
    return <Alert variant="destructive">{gate.reason}</Alert>;
  }

  const instance = gate.container.instance;
  const organizationId = gate.session.organizationId;
  const channels = await instance.channelsOf(organizationId);
  const baileys = channels.find((c) => c.provider === "baileys-gateway") ?? null;
  const cloud = channels.find((c) => c.provider === "cloud-api") ?? null;

  const live = isLiveContainer(gate.container);
  const gatewayRow = baileys && live ? await gate.container.gateways.findByChannel(organizationId, baileys.id) : null;
  const latestQr = baileys && live && gatewayRow ? await gate.container.gateways.latestQr(organizationId, baileys.id) : null;
  const healthEvents = baileys ? await instance.channelHealthEvents(organizationId, baileys.id, 5) : [];

  const qrAgeSeconds = latestQr ? Math.floor((Date.now() - latestQr.occurredAt.getTime()) / 1000) : null;
  const qrExpired = qrAgeSeconds !== null && qrAgeSeconds > 120;

  const BAILEYS_STATUS_LABEL: Record<string, string> = {
    online: strings.canales.baileys.status.online,
    degraded: strings.canales.baileys.status.degraded,
    offline: strings.canales.baileys.status.offline,
    never_connected: strings.canales.baileys.status.never_connected,
    connecting: strings.canales.baileys.status.connecting,
    disconnected: strings.canales.baileys.status.disconnected,
  };

  const GATEWAY_STATUS_VARIANT: Record<string, "default" | "secondary" | "destructive" | "outline"> = {
    online: "secondary",
    degraded: "outline",
    offline: "destructive",
    never_connected: "outline",
    connecting: "outline",
    disconnected: "destructive",
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{strings.canales.title}</h1>
        <p className="text-muted-foreground">{strings.canales.subtitle}</p>
      </div>
      <Separator />

      {/* Tarjeta principal: WhatsApp Baileys */}
      <section aria-labelledby="h-baileys">
        <h2 id="h-baileys" className="sr-only">{strings.canales.baileys.title}</h2>
        <Card className="border border-border">
          <CardHeader className="flex flex-row items-center justify-between gap-4">
            <div>
              <CardTitle className="text-lg">{strings.canales.baileys.title}</CardTitle>
              <p className="text-sm text-muted-foreground">{strings.canales.baileys.subtitle}</p>
            </div>
            {gatewayRow ? (
              <Badge variant={GATEWAY_STATUS_VARIANT[gatewayRow.status] ?? "outline"}>
                {BAILEYS_STATUS_LABEL[gatewayRow.status] ?? gatewayRow.status}
              </Badge>
            ) : null}
          </CardHeader>
          <CardContent className="space-y-4">
            {!baileys ? (
              <>
                <p className="text-sm text-muted-foreground">{strings.canales.baileys.noGateway}</p>
                <BaileysGatewayForm />
              </>
            ) : (
              <>
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div>
                    <p className="text-sm">
                      <span className="font-medium">Estado:</span>{" "}
                      {BAILEYS_STATUS_LABEL[gatewayRow?.status ?? "desconocido"] ?? gatewayRow?.status}
                      {gatewayRow?.lastHeartbeatAt ? (
                        <span className="text-muted-foreground ml-2">
                          · {strings.canales.baileys.heartbeat.label}: {gatewayRow.lastHeartbeatAt.toLocaleString()}
                        </span>
                      ) : null}
                      {gatewayRow?.version ? (
                        <span className="text-muted-foreground ml-2">
                          · {strings.canales.baileys.heartbeat.version}: {gatewayRow.version}
                        </span>
                      ) : null}
                    </p>
                  </div>
                  {gatewayRow?.status === "online" ? (
                    <Button variant="outline" size="sm">
                      {strings.canales.baileys.disconnect}
                    </Button>
                  ) : null}
                </div>
                {latestQr ? (
                  <QrDisplay qr={latestQr.qr} occurredAt={latestQr.occurredAt} expired={qrExpired} ageSeconds={qrAgeSeconds} gatewayStatus={gatewayRow?.status ?? undefined} />
                ) : (
                  <Alert variant="info">
                    <AlertTitle>{strings.canales.baileys.qr.noQr}</AlertTitle>
                    <AlertDescription>{strings.canales.baileys.created}</AlertDescription>
                  </Alert>
                )}
                <div className="border-t border-border pt-4 mt-4">
                  <h3 className="text-sm font-medium mb-2">{strings.canales.events.title}</h3>
                  {healthEvents.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{strings.canales.events.noEvents}</p>
                  ) : (
                    <ul className="space-y-1 text-sm">
                      {healthEvents.map((event) => (
                        <li key={event.id} className="flex justify-between">
                          <span className="text-muted-foreground">{event.occurredAt.toLocaleString()}</span>
                          <span>{event.kind}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </section>

      {/* Instrucciones explícitas cuando el gateway está dado de alta pero no conectado */}
      {baileys && gatewayRow && gatewayRow.status !== "online" && (
        <Card className="border border-border bg-amber-50/50">
          <CardHeader className="flex flex-row items-center justify-between gap-4">
            <div>
              <CardTitle className="text-lg">Cómo conectar WhatsApp (3 pasos)</CardTitle>
              <p className="text-sm text-muted-foreground">
                El gateway debe ejecutarse en tu máquina para recibir el QR y vincularse con WhatsApp.
              </p>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            <ol className="list-decimal list-inside space-y-2 text-sm">
              <li>
                <span className="font-medium">Paso 1 — Crea el gateway (hecho).</span> Se generó el secreto compartido. Copia el valor mostrado arriba antes de continuar.
              </li>
              <li>
                <span className="font-medium">Paso 2 — Ejecuta el gateway Baileys local.</span> En tu máquina, configura las variables de entorno y arranca el proceso:<br />
                <span className="text-xs font-mono text-muted-foreground block mt-1">
                  APP_URL: https://tu-dominio.com · GATEWAY_ID: TU_GATEWAY_ID · GATEWAY_SHARED_SECRET: EL_VALOR_COPIADO · GATEWAY_ENCRYPTION_KEY: CLAVE_32_BYTES_BASE64 · GATEWAY_ORGANIZATION_ID: TU_ORG_ID · GATEWAY_CHANNEL_ID: TU_CANAL_ID
                </span>
                <p className="text-xs text-muted-foreground mt-1">Luego ejecuta: <span className="font-mono">pnpm --filter gateway-baileys dev</span></p>
              </li>
              <li>
                <span className="font-medium">Paso 3 — Escanea el QR.</span> Cuando el gateway local arranque, el QR aparecerá abajo. Escánelo con WhatsApp (Vinculados → Vincular un dispositivo). El estado cambiará a "online" automáticamente.
              </li>
            </ol>
            <div className="flex items-center gap-2 pt-2">
              <span className={`text-xs font-medium ${gatewayRow.lastHeartbeatAt && Date.now() - gatewayRow.lastHeartbeatAt.getTime() < 5 * 60 * 1000 ? "text-green-700" : "text-amber-700"}`}>
                {gatewayRow.lastHeartbeatAt && Date.now() - gatewayRow.lastHeartbeatAt.getTime() < 5 * 60 * 1000
                  ? "● Gateway local: vivo (latido reciente)"
                  : "○ Gateway local: inactivo (sin latidos recientes)"}
              </span>
              {gatewayRow.lastHeartbeatAt && (
                <span className="text-xs text-muted-foreground ml-2">
                  · Último latido: {gatewayRow.lastHeartbeatAt.toLocaleString()}
                </span>
              )}
            </div>
          </CardContent>
        </Card>
      )}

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
                <>
                  <p className="text-sm">{cloud.displayName}</p>
                  <Button variant="outline" size="sm">Comprobar salud</Button>
                </>
              ) : (
                <>
                  <p className="text-sm text-muted-foreground">{strings.canales.cloud.noChannel}</p>
                  <Button variant="outline" size="sm" className="w-full">
                    {strings.canales.cloud.create}
                  </Button>
                </>
              )}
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
