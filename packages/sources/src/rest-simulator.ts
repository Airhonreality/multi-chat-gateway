/**
 * API REST simulada para pruebas y modo mock. Responde con la misma forma que el conector espera:
 * `{ <itemsField>: [...], <nextCursorField>: token | null }`. Filtra por el parámetro incremental y
 * puede fallar en llamadas indicadas (429, 500) o exigir un Bearer concreto (401).
 */
export interface SimulatedRestOptions {
  /** Registros actuales. Se leen en cada llamada, así que una prueba puede mutarlos. */
  records: Array<Record<string, unknown>>;
  updatedAtField: string;
  pageSize?: number;
  itemsField?: string;
  nextCursorField?: string;
  incrementalParam?: string;
  /**
   * Llamadas (1-based) que fallan con el estado indicado, una sola vez cada una. Se leen en cada
   * llamada, así que una prueba puede añadir fallos después de crear el simulador.
   */
  failOnCall?: Array<{ call: number; status: number }>;
  requiredBearer?: string;
}

export interface SimulatedRestApi {
  fetch: (url: string, init: { headers: Record<string, string> }) => Promise<Response>;
  calls: string[];
}

export function createSimulatedRestApi(options: SimulatedRestOptions): SimulatedRestApi {
  const calls: string[] = [];
  const consumed = new Set<number>();
  const itemsField = options.itemsField ?? "data";
  const nextField = options.nextCursorField ?? "next_cursor";
  const incremental = options.incrementalParam ?? "updated_since";

  const respond = (status: number, body: unknown): Response =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  return {
    calls,
    fetch: async (url, init) => {
      calls.push(url);
      const planned = options.failOnCall?.find((f) => f.call === calls.length && !consumed.has(f.call));
      if (planned !== undefined) {
        consumed.add(planned.call);
        return respond(planned.status, { error: "simulado" });
      }
      if (options.requiredBearer !== undefined && init.headers.authorization !== `Bearer ${options.requiredBearer}`) {
        return respond(401, { error: "credenciales" });
      }
      const u = new URL(url);
      const pageSize = Number(u.searchParams.get("limit") ?? options.pageSize ?? 100);
      const since = u.searchParams.get(incremental);
      const start = Number((u.searchParams.get("cursor") ?? "p:0").slice(2));
      const sinceTime = since === null ? null : Date.parse(since);
      const visible = options.records.filter((r) => {
        if (sinceTime === null) return true;
        const at = r[options.updatedAtField];
        return typeof at !== "string" || Date.parse(at) > sinceTime;
      });
      const page = visible.slice(start, start + pageSize);
      const end = start + pageSize;
      const token = end < visible.length ? `p:${end}` : null;
      return respond(200, { [itemsField]: page, [nextField]: token });
    },
  };
}
