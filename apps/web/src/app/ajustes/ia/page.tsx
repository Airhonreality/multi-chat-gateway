import { redirect } from "next/navigation";
import { adminGate } from "@/lib/secrets/admin";
import { SecretForm } from "@/lib/secrets/secret-form";
import { Shell } from "@/app/ajustes/shell";
import { aiKeyAction } from "./actions";
import { AiSettingsForm } from "./forms";
import { readAiSettings } from "./service";
import { AI_PROFILES } from "./profiles";
import { Alert } from "@/components/ui/alert";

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
        <Alert variant="destructive">No tienes permiso para cambiar los ajustes de IA.</Alert>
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
        <h2 id="h-clave">Clave del proveedor</h2>
        <SecretForm
          name="ai.anthropic.api_key"
          configured={key !== null}
          fingerprint={key?.fingerprint ?? null}
          keyVersion={key?.keyVersion ?? null}
          action={aiKeyAction}
        />
      </section>

      <section aria-labelledby="h-ajustes">
        <h2 id="h-ajustes">Proveedor, perfil y presupuesto</h2>
        <AiSettingsForm settings={settings} />
        <p data-testid="ai-profile-current">
          Perfil activo: {AI_PROFILES[settings.profile].label}
          {profiles.length > 0 ? ` (versión de etapa: ${profiles.map((p) => `${p.role} v${p.version}`).join(", ")})` : ""}
        </p>
      </section>
    </Shell>
  );
}
