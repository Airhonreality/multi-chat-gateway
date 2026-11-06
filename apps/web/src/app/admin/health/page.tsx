import { loadEnv } from "@agency/core";
import { getRuntime } from "@/lib/runtime";
import { buildHealthReport, type HealthReport, type HealthState } from "./health-report";

/**
 * /admin/health: estado operativo de la instancia (doc 05, F0.16 y F6). Solo muestra estados y
 * conteos. AVISO: no tiene autenticación hasta que E12 incorpore Better Auth (inconsistencias.md,
 * I-04). No exponer la URL públicamente antes de eso.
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
      const { container } = await getRuntime();
      return buildHealthReport({ dataMode: "mock", configError: null, container, now, dailyLimitMicroUsd: limitMicro });
    }
    return buildHealthReport({ dataMode: "live", configError: null, container: null, now, dailyLimitMicroUsd: limitMicro });
  } catch {
    // El mensaje de loadEnv lista nombres de variables; se omite para no mostrar nada de configuración.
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
  const r = await currentReport();
  return (
    <main style={{ padding: "24px", fontFamily: "system-ui, sans-serif", maxWidth: 880 }}>
      <h1>Salud de la instancia</h1>
      <p>Comprobado: <time dateTime={r.checkedAt}>{r.checkedAt}</time></p>
      <p role="note">
        Pantalla sin autenticación hasta E12 (Better Auth). No exponer públicamente.
      </p>

      <section aria-labelledby="h-modo">
        <h2 id="h-modo">Modo de datos</h2>
        <p>
          <strong>{r.dataMode.value}</strong> · <Badge state={r.dataMode.state} /> · {r.dataMode.detail}
        </p>
      </section>

      <section aria-labelledby="h-base">
        <h2 id="h-base">Base de datos</h2>
        <p>
          <Badge state={r.database.state} /> · {r.database.kind} · {r.database.detail}
        </p>
      </section>

      <section aria-labelledby="h-jobs">
        <h2 id="h-jobs">Cola de jobs (outbox)</h2>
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
    </main>
  );
}
