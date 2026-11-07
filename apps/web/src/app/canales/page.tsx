import { redirect } from "next/navigation";
import { adminGate } from "@/lib/secrets/admin";
import { SecretForm } from "@/lib/secrets/secret-form";
import { rotateCredentialAction } from "./actions";
import { CHANNEL_CREDENTIALS, CHANNEL_STATUS_LABEL } from "./service";
import { CloudApiForm, HealthButton } from "./forms";
import { Shell } from "@/app/ajustes/shell";

/**
 * /canales (docs/05, F2 ítem 6): alta de WhatsApp Cloud API, estado y salud, rotación de credenciales.
 * Solo `admin:manage`. Baileys aparece como canal local pendiente de la ola 2.
 */
export const dynamic = "force-dynamic";

export default async function CanalesPage() {
  const gate = await adminGate();
  if (gate.kind === "anonymous") redirect("/acceso?next=/canales");
  if (gate.kind === "forbidden") return <Shell current="canales"><p role="alert">No tienes permiso para administrar canales.</p></Shell>;
  if (gate.kind === "unavailable") return <Shell current="canales"><p role="alert">{gate.reason}</p></Shell>;

  const instance = gate.container.instance;
  const secrets = gate.secrets;
  const organizationId = gate.session.organizationId;
  const channels = await instance.channelsOf(organizationId);
  const cloud = channels.find((c) => c.provider === "cloud-api") ?? null;
  const credentials = await Promise.all(
    CHANNEL_CREDENTIALS.map(async (name) => ({ name, meta: await secrets.meta({ organizationId, name }) })),
  );
  const events = cloud ? await instance.channelHealthEvents(organizationId, cloud.id, 8) : [];

  return (
    <Shell current="canales">
      <section aria-labelledby="h-cloud">
        <h2 id="h-cloud">WhatsApp Cloud API</h2>
        {cloud ? (
          <>
            <p data-testid="channel-card" data-status={cloud.status}>
              <strong>{cloud.displayName}</strong> · número <code>{cloud.externalAccountId}</code> · estado{" "}
              <strong>{CHANNEL_STATUS_LABEL[cloud.status] ?? cloud.status}</strong>
            </p>
            <HealthButton channelId={cloud.id} />

            <h3>Credenciales</h3>
            {CHANNEL_CREDENTIALS.map((name) => {
              const meta = credentials.find((c) => c.name === name)?.meta ?? null;
              return (
                <div key={name} style={{ borderTop: "1px solid #ddd", padding: "8px 0" }}>
                  <SecretForm
                    name={name}
                    configured={meta !== null}
                    fingerprint={meta?.fingerprint ?? null}
                    keyVersion={meta?.keyVersion ?? null}
                    action={rotateCredentialAction}
                    extra={[["channelId", cloud.id]]}
                  />
                </div>
              );
            })}

            <h3>Eventos recientes</h3>
            {events.length === 0 ? (
              <p>Sin eventos.</p>
            ) : (
              <ul data-testid="channel-events">
                {events.map((event) => (
                  <li key={event.id} data-kind={event.kind}>
                    <time dateTime={event.occurredAt.toISOString()}>{event.occurredAt.toISOString()}</time> · {event.kind}
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : (
          <>
            <p>No hay canal cloud-api. Da de alta el número con sus tres credenciales.</p>
            <CloudApiForm />
          </>
        )}
      </section>

      <section aria-labelledby="h-baileys">
        <h2 id="h-baileys">WhatsApp no oficial (Baileys)</h2>
        <p data-testid="baileys-pending" data-state="pendiente">
          Canal local pendiente: se completa en la ola 2 (gateway en máquina propia). No se puede configurar todavía.
        </p>
      </section>
    </Shell>
  );
}
