import { strings } from "@/lib/strings";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { loadEnv } from "@agency/core";
import { decideAccess } from "@/lib/auth/guard";
import { resolveSession } from "@/lib/auth/session";
import { logger } from "@/lib/log/logger";
import { getRuntime } from "@/lib/runtime";
import { buildHealthReport, type HealthReport, type HealthState } from "./health-report";

/**
 * /admin/health: estado operativo de la instancia (doc 05, F0.16 y F6). Solo muestra estados y
 * conteos. Acceso: solo administradores (E12, hallazgo B).
 */
export const dynamic = "force-dynamic";

const LABEL: Record<HealthState, string> = {
  ok: "Correcto",
  atencion: "Atención",
  sin_datos: "Sin datos",
  no_cableado: "No cableado",
  error: "Error",
};

async function currentReport(): Promise<HealthReport> {
  const now = new Date();
  const dailyLimit = process.env.AI_BUDGET_USD_DAILY;
  const limitMicro = dailyLimit && /^\d+(\.\d{1,6})?$/.test(dailyLimit)
    ? BigInt(Math.round(Number(dailyLimit) * 1_000_000))
    : null;
  try {
    const env = loadEnv(process.env);
    if (env.mode === "mock") {
      const runtime = await getRuntime();
      const container = runtime.mode === "mock" ? runtime.container : null;
      return buildHealthReport({ dataMode: "mock", configError: null, container, now, dailyLimitMicroUsd: limitMicro });
    }
    return buildHealthReport({ dataMode: "live", configError: null, container: null, now, dailyLimitMicroUsd: limitMicro });
  } catch (error) {
    // El mensaje de loadEnv lista nombres de variables: se registra redactado y no se muestra en la página.
    logger.error("admin.health.config_invalid", { message: error instanceof Error ? error.message : String(error) });
    return buildHealthReport({
      dataMode: null,
      configError: "Configuración de nivel 0 no válida: revisar el registro del servidor",
      container: null,
      now,
      dailyLimitMicroUsd: limitMicro,
    });
  }
}

function Badge({ state }: { state: HealthState }) {
  return <span data-state={state}>{LABEL[state]}</span>;
}

export default async function AdminHealthPage() {
  const session = await resolveSession(process.env, await headers());
  if (!decideAccess(session, "admin:manage").allowed) notFound();
  const r = await currentReport();
  return (
    <div className="p-6 max-w-3xl mx-auto font-sans">
      <h1>{strings.adminHealth.title}</h1>
      <p>{strings.adminHealth.checkedAt}: <time dateTime={r.checkedAt}>{r.checkedAt}</time></p>

      <section aria-labelledby="h-modo">
        <h2 id="h-modo">{strings.adminHealth.dataMode}</h2>
        <p>
          <strong>{r.dataMode.value}</strong> · <Badge state={r.dataMode.state} /> · {r.dataMode.detail}
        </p>
      </section>

      <section aria-labelledby="h-base">
        <h2 id="h-base">{strings.adminHealth.database}</h2>
        <p>
          <Badge state={r.database.state} /> · {r.database.kind} · {r.database.detail}
        </p>
      </section>

      <section aria-labelledby="h-jobs">
        <h2 id="h-jobs">{strings.adminHealth.jobs}</h2>
        <p>
          <Badge state={r.jobs.state} /> · Pendientes: <span data-count="pending">{r.jobs.pending}</span>{" "}
          (reintento: {r.jobs.retry}, reclamados: {r.jobs.claimed}) · Dead: <span data-count="dead">{r.jobs.dead}</span>
        </p>
        <p>{r.jobs.detail}</p>
      </section>

      <section aria-labelledby="h-rt">
        <h2 id="h-rt">Realtime</h2>
        <p>
          <Badge state={r.realtime.state} /> · Última entrega:{" "}
          {r.realtime.lastDeliveredAt ? <time dateTime={r.realtime.lastDeliveredAt}>{r.realtime.lastDeliveredAt}</time> : "ninguna"}
        </p>
        <p>{r.realtime.detail}</p>
      </section>

      <section aria-labelledby="h-ia">
        <h2 id="h-ia">Presupuesto de IA del día ({r.aiBudget.day}, UTC)</h2>
        <p>
          <Badge state={r.aiBudget.state} /> · Gastado: {r.aiBudget.spentUsd ?? "—"} USD · Límite:{" "}
          {r.aiBudget.limitUsd ?? "no configurado"} USD
        </p>
        <p>{r.aiBudget.detail}</p>
      </section>
    </div>
  );
}
