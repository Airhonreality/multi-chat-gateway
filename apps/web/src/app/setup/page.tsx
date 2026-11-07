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

/**
 * /setup: asistente de instalación (docs/06, sección 3). Orden:
 * 1. Con SETUP_TOKEN, pide el token (formulario; el acceso queda en una cookie firmada).
 * 2. Sin modo live, sin nivel 0 válido o sin base disponible: muestra la comprobación de solo lectura
 *    (nombres de variables, nunca valores) y no escribe nada.
 * 3. Con live: propietario, datos de la instancia, secretos de nivel 1 (omitibles), cierre.
 * Con la instalación completada responde 404.
 */
export const dynamic = "force-dynamic";

const STATUS_LABEL = { listo: "Listo", pendiente: "Pendiente", manual: "Manual" } as const;

export default async function SetupPage() {
  const access = decideSetupAccess(process.env, await setupGateOpen());
  if (access === "not_found") notFound();
  if (access === "token_required") {
    return (
      <Shell title="Asistente de instalación">
        <p>Esta instancia exige el token de instalación (SETUP_TOKEN). Introdúcelo para continuar.</p>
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

function Shell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main style={{ padding: "24px", fontFamily: "system-ui, sans-serif", maxWidth: 880 }}>
      <h1>{title}</h1>
      {children}
    </main>
  );
}

function Wizard({ state, devHttpAppUrl }: { state: SetupState; devHttpAppUrl: boolean }) {
  const ownerDone = state.status !== "pending";
  const instanceDone = state.instanceConfigured;
  return (
    <Shell title="Asistente de instalación">
      {devHttpAppUrl ? (
        <p role="note">APP_URL usa http:// (aceptado en desarrollo). En producción debe ser HTTPS.</p>
      ) : null}
      <ol aria-label="Pasos" style={{ paddingLeft: 18 }}>
        <li data-step="verificacion" data-state="listo">Verificación de nivel 0: correcta.</li>
        <li data-step="propietario" data-state={ownerDone ? "listo" : "pendiente"}>
          Propietario {ownerDone ? "creado" : "pendiente"}.
        </li>
        <li data-step="instancia" data-state={instanceDone ? "listo" : "pendiente"}>
          Datos de la instancia {instanceDone ? "guardados" : "pendientes"}.
        </li>
        <li data-step="secretos" data-state={instanceDone ? "pendiente" : "bloqueado"}>
          Secretos de nivel 1 (omitibles; también se pueden añadir después en /canales y /ajustes/ia).
        </li>
        <li data-step="gateway" data-state="manual">
          Gateway WhatsApp no oficial: no disponible en esta versión (ola 2).
        </li>
        <li data-step="cierre" data-state="pendiente">Cierre de la instalación.</li>
      </ol>

      {!ownerDone ? (
        <section aria-labelledby="h-owner">
          <h2 id="h-owner">3 · Propietario</h2>
          <OwnerForm />
        </section>
      ) : null}

      {ownerDone && !instanceDone ? (
        <section aria-labelledby="h-instancia">
          <h2 id="h-instancia">4 · Datos de la instancia</h2>
          <InstanceForm />
        </section>
      ) : null}

      {instanceDone ? (
        <section aria-labelledby="h-secretos">
          <h2 id="h-secretos">5 · Secretos de nivel 1</h2>
          <p>Cada secreto se prueba antes de guardarse. Los que dejes en blanco se pueden añadir después.</p>
          {SECRET_NAMES.map((name) => (
            <div key={name} style={{ borderTop: "1px solid #ddd", padding: "8px 0" }}>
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
          <h2 id="h-cierre">7 · Cierre</h2>
          <CloseForm />
        </section>
      ) : null}
    </Shell>
  );
}

function ReadOnlyCheck({ result, unavailable = false }: { result: Level0Result; unavailable?: boolean }) {
  const raw = process.env;
  return (
    <main style={{ padding: "24px", fontFamily: "system-ui, sans-serif", maxWidth: 880 }}>
      <h1>Asistente de instalación</h1>
      <p>
        Comprobación de nivel 0 para <code>DATA_MODE=live</code>: lo que el arranque en producción necesita.
        {raw.DATA_MODE === "mock" ? " Este servidor usa DATA_MODE=mock, así que el resultado describe lo que haría falta para live." : null}
        {unavailable ? " La base de datos no respondió o la clave maestra no es válida; el asistente no puede continuar." : null}
      </p>

      <section aria-labelledby="h-nivel0">
        <h2 id="h-nivel0">Variables de arranque</h2>
        {result.ok ? (
          <p data-state="ok">Nivel 0 completo y válido.</p>
        ) : (
          <>
            <p data-state="incompleto">Faltan o no son válidas {result.issues.length} variable(s):</p>
            <ul data-testid="issues">
              {result.issues.map((issue) => (
                <li key={issue.name} data-kind={issue.kind}>
                  <code>{issue.name}</code>: {issue.kind === "missing" ? "falta" : `no válida: ${issue.detail}`}
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <section aria-labelledby="h-titular">
        <h2 id="h-titular">Pasos del titular (cuentas y decisiones)</h2>
        <ul data-testid="holder-steps" style={{ listStyle: "none", padding: 0 }}>
          {HOLDER_STEPS.map((step) => {
            const status = holderStepStatus(step, raw, result.issues);
            return (
              <li key={step.id} data-step={step.id} data-state={status}>
                <strong>{STATUS_LABEL[status]}</strong> · {step.title}
              </li>
            );
          })}
        </ul>
      </section>

      <p>
        Para generar claves y guardar DATABASE_URL en <code>.env.local</code> (fuera de Git), ejecutar{" "}
        <code>pnpm setup:instance</code> en la terminal.
      </p>
    </main>
  );
}
