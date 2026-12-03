import { redirect } from "next/navigation";
import { adminGate } from "@/lib/secrets/admin";
import { SecretForm } from "@/lib/secrets/secret-form";
import { Shell } from "@/app/ajustes/shell";
import { aiKeyAction } from "./actions";
import { AiSettingsForm } from "./forms";
import { readAiSettings } from "./service";
import { AI_PROFILES } from "./profiles";
import { Alert } from "@/components/ui/alert";
import { strings } from "@/lib/strings";

/**
 * /ajustes/ia (docs/05, F4): proveedor, perfil de modelo, presupuesto diario y la clave del proveedor
 * (secreto de nivel 1). Solo `admin:manage`.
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
  const settings = await readAiSettings(gate.container.instance);
  const key = await gate.secrets.meta({ organizationId, name: "ai.anthropic.api_key" });
  const profiles = await gate.container.instance.latestAiProfiles(organizationId);

  return (
    <Shell current="ia">
      <section aria-labelledby="h-clave">
        <h2 id="h-clave">{strings.aiSettings.keyTitle}</h2>
        <SecretForm
          name="ai.anthropic.api_key"
          configured={key !== null}
          fingerprint={key?.fingerprint ?? null}
          keyVersion={key?.keyVersion ?? null}
          action={aiKeyAction}
        />
      </section>

      <section aria-labelledby="h-ajustes">
        <h2 id="h-ajustes">{strings.aiSettings.settingsTitle}</h2>
        <AiSettingsForm settings={settings} />
        <p data-testid="ai-profile-current">
          {strings.aiSettings.activeProfile}: {AI_PROFILES[settings.profile].label}
          {profiles.length > 0
            ? ` ${strings.aiSettings.stageVersions.replace("{stages}", profiles.map((p) => strings.aiSettings.stageVersionItem.replace("{role}", p.role).replace("{version}", String(p.version))).join(", "))}`
            : ""}
        </p>
      </section>
    </Shell>
  );
}
