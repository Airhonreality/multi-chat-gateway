import { PAGE_TITLE_CLASS } from "@/components/ui/control-size";
import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { checkLevel0, HOLDER_STEPS, holderStepStatus, type Level0Result } from "./instance-check";
import { decideSetupAccess } from "./access";
import { setupGateOpen } from "./gate-server";
import { getRuntime } from "@/lib/runtime";
import { logger } from "@/lib/log/logger";
import { setupDepsFor } from "./deps";
import { readSetupState, type SetupState } from "./service";
import { SECRET_NAMES } from "@/lib/secrets/catalog";
import { CloseForm, InstanceForm, OwnerForm, TokenForm } from "./wizard-forms";
import { SecretForm } from "@/lib/secrets/secret-form";
import { secretStepAction } from "./actions";
import { strings } from "@/lib/strings";

const COPY = strings.setup;

/**
 * /setup: asistente de instalación (docs/06, sección 3). Orden:
 * 1. Con SETUP_TOKEN, pide el token (formulario; el acceso queda en una cookie firmada).
 * 2. Sin modo live, sin nivel 0 válido o sin base disponible: muestra la comprobación de solo lectura
 *    (nombres de variables, nunca valores) y no escribe nada.
 * 3. Con live: propietario, datos de la instancia, secretos de nivel 1 (omitibles), cierre.
 * Con la instalación completada responde 404.
 */
export const dynamic = "force-dynamic";

export default async function SetupPage() {
  const access = decideSetupAccess(process.env, await setupGateOpen());
  if (access === "not_found") notFound();
  if (access === "token_required") {
    return (
      <Shell title={COPY.title}>
        <p>{COPY.tokenRequired}</p>
        <TokenForm />
      </Shell>
    );
  }

  const level0 = checkLevel0(process.env);
  // En desarrollo (NODE_ENV distinto de production) se admite APP_URL http://; en producción es obligatorio HTTPS.
  const devHttpAppUrl = process.env.NODE_ENV !== "production" && /^http:\/\//.test(process.env.APP_URL ?? "");
  const blocking = level0.issues.filter((i) => !(devHttpAppUrl && i.name === "APP_URL" && i.kind === "invalid"));
  if (process.env.DATA_MODE !== "live" || blocking.length > 0) {
    return <ReadOnlyCheck result={level0} />;
  }

  let state: SetupState | null = null;
  let deps = null;
  try {
    const runtime = await getRuntime();
    if (runtime.mode === "live") {
      deps = setupDepsFor(runtime.container, process.env);
      if (deps) {
        await runtime.container.instance.ensureInstallation(1);
        state = await readSetupState(deps);
      }
    }
  } catch (error) {
    // La base no responde o la clave maestra es inválida: se muestra la comprobación, sin detalles de conexión.
    logger.error("setup.read_failed", { reason: error instanceof Error ? error.name : "error" });
    return <ReadOnlyCheck result={level0} unavailable />;
  }
  if (!state || !deps) return <ReadOnlyCheck result={level0} unavailable />;
  if (state.status === "completed") notFound();

  return <Wizard state={state} devHttpAppUrl={devHttpAppUrl} />;
}

/** El layout ya aporta el <main>: aquí solo un contenedor (sin landmark anidado). */
function Shell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="p-6 max-w-3xl mx-auto">
      <h1 className={PAGE_TITLE_CLASS}>{title}</h1>
      {children}
    </div>
  );
}

function Wizard({ state, devHttpAppUrl }: { state: SetupState; devHttpAppUrl: boolean }) {
  const ownerDone = state.status !== "pending";
  const instanceDone = state.instanceConfigured;
  return (
    <Shell title={COPY.title}>
      {devHttpAppUrl ? <p role="note">{COPY.devHttpNote}</p> : null}
      <ol aria-label={COPY.stepsLabel} className="pl-4 list-disc space-y-1">
        <li data-step="verificacion" data-state="listo">{COPY.stepLevel0}</li>
        <li data-step="propietario" data-state={ownerDone ? "listo" : "pendiente"}>
          {ownerDone ? COPY.stepOwnerCreated : COPY.stepOwnerPending}
        </li>
        <li data-step="instancia" data-state={instanceDone ? "listo" : "pendiente"}>
          {instanceDone ? COPY.stepInstanceSaved : COPY.stepInstancePending}
        </li>
        <li data-step="secretos" data-state={instanceDone ? "pendiente" : "bloqueado"}>{COPY.stepSecrets}</li>
        <li data-step="gateway" data-state="manual">{COPY.stepGateway}</li>
        <li data-step="cierre" data-state="pendiente">{COPY.stepClose}</li>
      </ol>

      {!ownerDone ? (
        <section aria-labelledby="h-owner">
          <h2 id="h-owner">{COPY.ownerSection}</h2>
          <OwnerForm />
        </section>
      ) : null}

      {ownerDone && !instanceDone ? (
        <section aria-labelledby="h-instancia">
          <h2 id="h-instancia">{COPY.instanceSection}</h2>
          <InstanceForm />
        </section>
      ) : null}

      {instanceDone ? (
        <section aria-labelledby="h-secretos">
          <h2 id="h-secretos">{COPY.secretsSection}</h2>
          <p>{COPY.secretsIntro}</p>
          {SECRET_NAMES.map((name) => (
            <div key={name} className="border-t border-border py-2">
              <SecretForm
                name={name}
                configured={state.secrets[name].configured}
                fingerprint={state.secrets[name].fingerprint}
                keyVersion={state.secrets[name].keyVersion}
                action={secretStepAction}
              />
            </div>
          ))}
        </section>
      ) : null}

      {instanceDone ? (
        <section aria-labelledby="h-cierre">
          <h2 id="h-cierre">{COPY.closeSection}</h2>
          <CloseForm />
        </section>
      ) : null}
    </Shell>
  );
}

function ReadOnlyCheck({ result, unavailable = false }: { result: Level0Result; unavailable?: boolean }) {
  const raw = process.env;
  return (
    <div className="p-6 max-w-3xl mx-auto">
      <h1 className={PAGE_TITLE_CLASS}>{COPY.title}</h1>
      <p>
        {COPY.readOnlyIntro}
        {raw.DATA_MODE === "mock" ? ` ${COPY.readOnlyMock}` : null}
        {unavailable ? ` ${COPY.readOnlyUnavailable}` : null}
      </p>

      <section aria-labelledby="h-nivel0">
        <h2 id="h-nivel0">{COPY.varsSection}</h2>
        {result.ok ? (
          <p data-state="ok">{COPY.level0Ok}</p>
        ) : (
          <>
            <p data-state="incompleto">{COPY.level0Issues.replace("{count}", String(result.issues.length))}</p>
            <ul data-testid="issues">
              {result.issues.map((issue) => (
                <li key={issue.name} data-kind={issue.kind}>
                  <code>{issue.name}</code>:{" "}
                  {issue.kind === "missing" ? COPY.issueMissing : COPY.issueInvalid.replace("{detail}", issue.detail)}
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <section aria-labelledby="h-titular">
        <h2 id="h-titular">{COPY.holderSection}</h2>
        <ul data-testid="holder-steps" className="list-none p-0">
          {HOLDER_STEPS.map((step) => {
            const status = holderStepStatus(step, raw, result.issues);
            return (
              <li key={step.id} data-step={step.id} data-state={status}>
                <strong>{COPY.stepStatus[status]}</strong> · {step.title}
              </li>
            );
          })}
        </ul>
      </section>

      <p>{COPY.generateKeysHint}</p>
    </div>
  );
}
