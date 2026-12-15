import { redirect } from "next/navigation";
import { adminGate } from "@/lib/secrets/admin";
import { resolveAiAdapterFor } from "@/lib/ai/adapter";
import { Shell } from "@/app/ajustes/shell";
import { AI_PRESETS, AI_ROLE_LABELS, AI_ROLES } from "./profiles";
import { readAiConnections, readAiSettings } from "./service";
import { ConnectionList, NewConnectionForm } from "./connection-forms";
import { ModelsPanel } from "./models-panel";
import { Alert } from "@/components/ui/alert";
import { strings } from "@/lib/strings";

/**
 * /ajustes/ia (docs/decisions/e14-agentes-mcp.md, sección 1): conexiones de proveedor, modelo por
 * etapa y presupuesto diario. Solo `admin:manage`. Ninguna clave sale de esta página: solo se
 * muestra la huella del secreto y el estado del motor.
 */
export const dynamic = "force-dynamic";

export default async function AiSettingsPage() {
  const gate = await adminGate();
  if (gate.kind === "anonymous") redirect("/acceso?next=/ajustes/ia");
  if (gate.kind === "forbidden") {
    return (
      <Shell current="ia">
        <Alert variant="destructive">{strings.aiSettings.noPermission}</Alert>
      </Shell>
    );
  }
  if (gate.kind === "unavailable") {
    return (
      <Shell current="ia">
        <Alert variant="destructive">{gate.reason}</Alert>
      </Shell>
    );
  }

  const organizationId = gate.session.organizationId;
  const instance = gate.container.instance;
  const [connections, settings] = await Promise.all([readAiConnections(instance), readAiSettings(instance)]);
  const metas = await Promise.all(connections.map((c) => gate.secrets.meta({ organizationId, name: c.secretName })));
  const fingerprints: Record<string, string | null> = {};
  connections.forEach((c, i) => {
    fingerprints[c.id] = metas[i]?.fingerprint ?? null;
  });
  // Comprueba que el motor puede usar la conexión activa. La clave se lee aquí solo para esa comprobación.
  const adapter = await resolveAiAdapterFor(gate.container, organizationId);

  return (
    <Shell current="ia">
      <section aria-labelledby="h-estado">
        <h2 id="h-estado">{strings.aiSettings.statusTitle}</h2>
        <p data-testid="ai-status">{describeStatus(adapter.status)}</p>
      </section>

      <section aria-labelledby="h-conexiones" className="mt-8">
        <h2 id="h-conexiones">{strings.aiSettings.connectionsTitle}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{strings.aiSettings.connectionsHelp}</p>
        <div className="mt-4">
          <ConnectionList connections={connections} fingerprints={fingerprints} />
        </div>
        <NewConnectionForm />
      </section>

      <section aria-labelledby="h-modelos" className="mt-8">
        <h2 id="h-modelos">{strings.aiSettings.settingsTitle}</h2>
        <div className="mt-4">
          <ModelsPanel connections={connections} settings={settings} />
        </div>
      </section>
    </Shell>
  );
}

function describeStatus(status: Awaited<ReturnType<typeof resolveAiAdapterFor>>["status"]): string {
  if (status.mode === "simulado") {
    return `${strings.aiSettings.simulatedPrefix} ${status.reason}`;
  }
  const preset = AI_PRESETS[status.preset].label;
  const models = AI_ROLES.map((role) => `${AI_ROLE_LABELS[role].toLowerCase()} ${status.models[role]}`).join(", ");
  return strings.aiSettings.realStatus.replace("{name}", status.connectionName).replace("{preset}", preset).replace("{models}", models);
}
