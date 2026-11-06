import { notFound } from "next/navigation";
import { decideSetupAccess } from "./access";
import { HOLDER_STEPS, checkLevel0, holderStepStatus } from "./instance-check";

/**
 * /setup: asistente de instalación (E12, docs/06 sección 3). Esta versión es de solo lectura:
 * comprueba el nivel 0 con las variables del proceso y muestra los pasos del titular. No escribe
 * nada, no guarda valores y no llama a servicios externos. Nunca muestra valores de variables.
 * Para generar claves y .env.local, usar `pnpm setup:instance` en la terminal.
 */
export const dynamic = "force-dynamic";

const STATUS_LABEL = { listo: "Listo", pendiente: "Pendiente", manual: "Manual" } as const;

export default async function SetupPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const token = Array.isArray(params.token) ? params.token[0] : params.token;
  const access = decideSetupAccess(process.env, token);
  if (access === "not_found") notFound();

  if (access === "token_required") {
    return (
      <main style={{ padding: "24px", fontFamily: "system-ui, sans-serif", maxWidth: 880 }}>
        <h1>Asistente de instalación</h1>
        <p>Esta instancia está en producción. Introduce el token de instalación (SETUP_TOKEN).</p>
        <form method="get">
          <label htmlFor="setup-token">Token de instalación</label>{" "}
          <input id="setup-token" name="token" type="password" autoComplete="off" required />{" "}
          <button type="submit">Continuar</button>
        </form>
      </main>
    );
  }

  const raw = process.env;
  const result = checkLevel0(raw);

  return (
    <main style={{ padding: "24px", fontFamily: "system-ui, sans-serif", maxWidth: 880 }}>
      <h1>Asistente de instalación</h1>
      <p>
        Comprobación de nivel 0 para <code>DATA_MODE=live</code>: lo que el arranque en producción necesita.
        {raw.DATA_MODE === "mock" ? " Este servidor usa DATA_MODE=mock, así que el resultado describe lo que haría falta para live." : null}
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
