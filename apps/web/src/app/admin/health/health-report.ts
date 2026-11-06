import { budgetState, utcDay } from "@agency/core";
import { ORG_CARPINTERIA, type MockContainer } from "@agency/mock";

/**
 * Informe de salud de /admin/health. Solo contiene estados y conteos: nunca identificadores de
 * organización, nombres, contenido de mensajes, teléfonos ni valores de secretos.
 */
export type HealthState = "ok" | "atencion" | "sin_datos" | "no_cableado" | "error";

export interface HealthReport {
  checkedAt: string;
  dataMode: { state: HealthState; value: string; detail: string };
  database: { state: HealthState; kind: "memoria-mock" | "postgres" | "no-cableada"; detail: string };
  jobs: {
    state: HealthState;
    pending: number;
    retry: number;
    claimed: number;
    dead: number;
    detail: string;
  };
  realtime: { state: HealthState; lastDeliveredAt: string | null; detail: string };
  aiBudget: {
    state: HealthState;
    day: string;
    spentUsd: string | null;
    limitUsd: string | null;
    detail: string;
  };
}

export interface HealthInput {
  /** Valor de DATA_MODE tal como lo valida loadEnv, o null si la configuración no es válida. */
  dataMode: "mock" | "live" | null;
  /** Mensaje genérico cuando la configuración de nivel 0 no valida (sin valores). */
  configError: string | null;
  container: MockContainer | null;
  now: Date;
  /** Límite diario de IA en micro-USD. null = no configurado (AI_BUDGET_USD_DAILY aún no se valida). */
  dailyLimitMicroUsd: bigint | null;
}

const MICRO_PER_USD = 1_000_000;

function usd(micro: bigint): string {
  return (Number(micro) / MICRO_PER_USD).toFixed(6);
}

export async function buildHealthReport(input: HealthInput): Promise<HealthReport> {
  const checkedAt = input.now.toISOString();

  if (input.configError !== null || input.dataMode === null) {
    const detail = input.configError ?? "Configuración de nivel 0 no válida";
    return {
      checkedAt,
      dataMode: { state: "error", value: "desconocido", detail },
      database: { state: "error", kind: "no-cableada", detail: "No se puede determinar sin configuración válida" },
      jobs: { state: "error", pending: 0, retry: 0, claimed: 0, dead: 0, detail },
      realtime: { state: "error", lastDeliveredAt: null, detail },
      aiBudget: { state: "error", day: utcDay(input.now), spentUsd: null, limitUsd: null, detail },
    };
  }

  if (input.dataMode === "live") {
    const detail = "Adaptadores de base, jobs y realtime de producción aún no cableados (E5, E6 y E12)";
    return {
      checkedAt,
      dataMode: { state: "ok", value: "live", detail: "Modo de datos real" },
      database: { state: "no_cableado", kind: "no-cableada", detail },
      jobs: { state: "no_cableado", pending: 0, retry: 0, claimed: 0, dead: 0, detail },
      realtime: { state: "no_cableado", lastDeliveredAt: null, detail },
      aiBudget: { state: "no_cableado", day: utcDay(input.now), spentUsd: null, limitUsd: null, detail },
    };
  }

  const c = input.container;
  if (!c) throw new Error("buildHealthReport: modo mock sin contenedor");

  const counts = await c.outbox.countByStatus();
  const pending = counts.pending + counts.retry + counts.claimed;
  const dead = counts.dead;
  const lastDelivery = c.realtime.lastDelivery();
  const day = utcDay(input.now);
  const spent = await c.aiBudget.spentOn(ORG_CARPINTERIA.id, day);

  let budgetLevel: HealthState = "no_cableado";
  let limitUsd: string | null = null;
  let budgetDetail = "Límite diario no configurado (AI_BUDGET_USD_DAILY aún no se valida en env.ts)";
  if (input.dailyLimitMicroUsd !== null) {
    limitUsd = usd(input.dailyLimitMicroUsd);
    const level = budgetState(spent, input.dailyLimitMicroUsd);
    budgetLevel = level === "ok" ? "ok" : "atencion";
    budgetDetail = level === "exhausted" ? "Presupuesto agotado: la IA solo redacta borradores" : `Estado del presupuesto: ${level}`;
  }

  return {
    checkedAt,
    dataMode: { state: "ok", value: "mock", detail: `Escenario mock: ${c.scenario}` },
    database: {
      state: "ok",
      kind: "memoria-mock",
      detail: "Repositorios en memoria con fixtures; no hay base real conectada",
    },
    jobs: {
      state: dead > 0 ? "atencion" : "ok",
      pending,
      retry: counts.retry,
      claimed: counts.claimed,
      dead,
      detail: dead > 0 ? "Hay elementos del outbox en dead: ver docs/runbooks/mensajes-dead.md" : "Sin elementos dead",
    },
    realtime: {
      state: lastDelivery ? "ok" : "sin_datos",
      lastDeliveredAt: lastDelivery ? lastDelivery.toISOString() : null,
      detail: lastDelivery ? "Última entrega a un suscriptor" : "Aún no se ha entregado ningún evento",
    },
    aiBudget: {
      state: budgetLevel,
      day,
      spentUsd: usd(spent),
      limitUsd,
      detail: budgetDetail,
    },
  };
}
