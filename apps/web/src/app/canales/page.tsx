import { redirect } from "next/navigation";
import { adminGate } from "@/lib/secrets/admin";
import { isLiveContainer } from "@/lib/runtime";
import { ErrorState, PageHeader } from "@/components/ui/index";
import { destinoSinPermiso } from "@/lib/permiso-redireccion";
import { Separator } from "@/components/ui/separator";
import { strings } from "@/lib/strings";
import { HistoryImportPanel } from "@/components/history/history-import-panel";
import { SyncAllControl } from "@/app/sources/sync-controls";
import { AutoSyncOnOpen } from "@/components/sync/auto-sync-on-open";
import { listarDispositivosPendientesAction } from "./actions";
import { TarjetaWhatsApp } from "./tarjeta-whatsapp";
import { rutaRepoDesdeEntorno } from "./pairing-code";
import { readSyncRecord } from "./sync";
import { minutesSince } from "./sync-policy";
import { leerEstadoBaileys, QR_EXPIRY_MS } from "./estado-canal-lectura";
import { qrComoImagen } from "./qr-image";
import { tiempoDesde, tipoActividad, type DispositivoPendiente } from "./tarjeta-estado";
import { lineaDeSincronizacion } from "./sincronizacion-vista";

/**
 * /canales: una tarjeta por canal. WhatsApp es la tarjeta principal (conectar, aprobar, sincronizar, historial
 * y el menú "⋯"). Cloud API e Instagram quedan como una línea discreta. Solo `admin:manage`.
 */
export const dynamic = "force-dynamic";

const ACTIVIDAD = strings.canales.baileys.tarjeta.actividad;
const ACTIVIDAD_MAX = 5;

function textoActividad(kind: string): string {
  const tipo = tipoActividad(kind);
  if (tipo === "qr") return ACTIVIDAD.qr;
  if (tipo === "conectado") return ACTIVIDAD.conectado;
  if (tipo === "aviso") return ACTIVIDAD.aviso;
  return ACTIVIDAD.otro;
}

export default async function CanalesPage() {
  const gate = await adminGate();
  if (gate.kind === "anonymous") redirect("/acceso?next=/canales");
  // Sin permiso: a la bandeja con motivo (NAV-03, CG-30); no se sirve contenido de admin.
  if (gate.kind === "forbidden") redirect(destinoSinPermiso());
  if (gate.kind === "unavailable") {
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
  const repoDir = rutaRepoDesdeEntorno(process.env);
  // Una sola lectura del estado del canal (estadoDelCanal): la misma que usa la sincronización.
  const lectura = await leerEstadoBaileys({
    instance,
    gateways: live ? gate.container.gateways : null,
    organizationId,
    channels,
    now,
    repoDir,
  });
  const { qr: latestQr, decision } = lectura;
  const qrImagen = latestQr ? await qrComoImagen(latestQr.qr) : null;
  const qrAgeSeconds = latestQr ? Math.floor((now.getTime() - latestQr.occurredAt.getTime()) / 1000) : null;

  // Equipos que esperan aprobación (alta por código de dispositivo). Sin sesión válida o sin contrato, lista vacía.
  const pendientesRes = await listarDispositivosPendientesAction();
  const pendientes: ReadonlyArray<DispositivoPendiente> = pendientesRes.ok ? pendientesRes.dispositivos : [];

  // Estado actual de la importación del historial (lo que dice el gateway). Sin contenedor en vivo, no hay importación.
  const importacion = baileys && isLiveContainer(gate.container) ? await gate.container.historyImport.readProgress(organizationId, baileys.id) : null;
  const sync = baileys ? await readSyncRecord(instance, baileys.id) : null;
  const syncMinutos = sync ? minutesSince(sync.at, now) : null;
  const syncTiempo = sync ? tiempoDesde(syncMinutos, strings.canales.sync.age) : null;
  const sincronizacion = lineaDeSincronizacion(importacion, sync && syncTiempo !== null ? { ok: sync.ok, tiempo: syncTiempo } : null);
  const healthEvents = baileys ? await instance.channelHealthEvents(organizationId, baileys.id, 10) : [];
  const actividadEventos = healthEvents
    .filter((event) => tipoActividad(event.kind) !== null)
    .slice(0, ACTIVIDAD_MAX);

  const actividad =
    actividadEventos.length === 0 ? (
      <p className="text-sm text-muted-foreground">{strings.canales.baileys.tarjeta.menu.sinActividad}</p>
    ) : (
      <ul className="space-y-1 text-sm">
        {actividadEventos.map((event) => (
          <li key={event.id} className="flex justify-between gap-3">
            <span>{textoActividad(event.kind)}</span>
            <span className="text-xs text-muted-foreground">{event.occurredAt.toLocaleString()}</span>
          </li>
        ))}
      </ul>
    );

  return (
    <div className="space-y-6">
      <PageHeader title={strings.canales.title} description={strings.canales.subtitle} />
      {/* Sincronización automática al abrir: es de Canales (no del shell). El servidor decide si hace falta. */}
      <div className="flex justify-end">
        <AutoSyncOnOpen />
      </div>
      <Separator />

      <TarjetaWhatsApp
        channelId={baileys?.id ?? null}
        lanzador={repoDir !== null}
        decision={decision}
        pendientes={pendientes}
        qr={latestQr && qrImagen ? { qr: qrImagen, occurredAt: latestQr.occurredAt, expired: (qrAgeSeconds ?? 0) > QR_EXPIRY_MS / 1000, ageSeconds: qrAgeSeconds } : null}
        sincronizacion={sincronizacion}
        actividad={actividad}
        historial={baileys ? <HistoryImportPanel channelId={baileys.id} /> : null}
      />

      {channels.length > 1 ? (
        <div className="flex justify-end">
          <SyncAllControl disabled={false} />
        </div>
      ) : null}

      <p className="text-sm text-muted-foreground">
        {cloud ? `${cloud.displayName}. ` : null}
        {strings.canales.proximamente}
      </p>
    </div>
  );
}
