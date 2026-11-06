import { z } from "zod";
import { type DataSourcePort, type Result, type SourceConnector, type SourceCursor, type SourceEvent } from "@agency/core";
import { SourceConnectorError } from "./errors";
import { classifyRow, initialCursorOf, invalidConfig, type ReadRow } from "./rows";

/**
 * Conector de API REST (`rest_api`). Paginación por cursor opaco (`next_cursor`), filtro
 * incremental por parámetro de consulta y autenticación Bearer con secreto resuelto por nombre.
 * `fetch` y el lector de secretos se inyectan: sin red en pruebas ni en mock.
 */
export const RestSourceConfigSchema = z
  .object({
    kind: z.literal("rest_api"),
    baseUrl: z.url(),
    path: z.string().regex(/^\/[^?#]*$/),
    itemsField: z.string().min(1).max(60).default("data"),
    nextCursorField: z.string().min(1).max(60).default("next_cursor"),
    pageSize: z.number().int().min(1).max(500).default(100),
    updatedAtField: z.string().min(1).max(120).optional(),
    incrementalParam: z.string().min(1).max(60).default("updated_since"),
    secretRef: z.string().min(1).max(120).optional(),
  })
  .strict();

export type RestSourceConfig = z.output<typeof RestSourceConfigSchema>;

export type HttpFetch = (url: string, init: { headers: Record<string, string> }) => Promise<Response>;

export interface SecretReader {
  resolve(ref: string): Promise<string>;
}

export interface RestConnectorDeps {
  fetch: HttpFetch;
  secrets?: SecretReader;
}

export class RestApiConnector implements DataSourcePort, SourceConnector {
  readonly kind = "rest_api";

  constructor(private readonly deps: RestConnectorDeps) {}

  private parse(config: unknown): RestSourceConfig {
    const parsed = RestSourceConfigSchema.safeParse(config);
    if (!parsed.success) throw invalidConfig(parsed.error.issues.map((i) => i.message).join("; "));
    return parsed.data;
  }

  private async headers(cfg: RestSourceConfig): Promise<Record<string, string>> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (cfg.secretRef !== undefined) {
      if (!this.deps.secrets) throw new SourceConnectorError("AUTH_UNAVAILABLE", "No hay lector de secretos configurado");
      try {
        headers.authorization = `Bearer ${await this.deps.secrets.resolve(cfg.secretRef)}`;
      } catch {
        throw new SourceConnectorError("AUTH_UNAVAILABLE", "No se pudo resolver el secreto de la fuente");
      }
    }
    return headers;
  }

  private async request(cfg: RestSourceConfig, token: string | null, filterFrom: string | null): Promise<unknown> {
    const url = new URL(`${cfg.baseUrl.replace(/\/+$/, "")}${cfg.path}`);
    url.searchParams.set("limit", String(cfg.pageSize));
    if (token !== null) url.searchParams.set("cursor", token);
    if (filterFrom !== null) url.searchParams.set(cfg.incrementalParam, filterFrom);

    const headers = await this.headers(cfg);
    let response: Response;
    try {
      response = await this.deps.fetch(url.toString(), { headers });
    } catch {
      throw new SourceConnectorError("NETWORK", "Fallo de red al llamar a la API", true);
    }
    if (response.status === 401 || response.status === 403) {
      throw new SourceConnectorError("AUTH_FAILED", `La API rechazó las credenciales (${response.status})`);
    }
    if (response.status === 429 || response.status >= 500) {
      throw new SourceConnectorError("UPSTREAM_UNAVAILABLE", `La API no está disponible (${response.status})`, true);
    }
    if (!response.ok) throw new SourceConnectorError(`HTTP_${response.status}`, `La API respondió ${response.status}`);
    try {
      return await response.json();
    } catch {
      throw new SourceConnectorError("MALFORMED_RESPONSE", "La respuesta de la API no es JSON");
    }
  }

  async introspect(config: unknown): Promise<Result<{ sampleFields: string[] }, { code: string; message: string }>> {
    try {
      const cfg = this.parse(config);
      const body = (await this.request(cfg, null, null)) as Record<string, unknown>;
      const items = body?.[cfg.itemsField];
      const first = Array.isArray(items) ? items.find((i) => i !== null && typeof i === "object") : undefined;
      return { ok: true, value: { sampleFields: first ? Object.keys(first as object) : [] } };
    } catch (error) {
      return { ok: false, error: toError(error) };
    }
  }

  async healthcheck(config: unknown): Promise<Result<true, { code: string; message: string }>> {
    try {
      const cfg = this.parse(config);
      await this.request(cfg, null, null);
      return { ok: true, value: true };
    } catch (error) {
      return { ok: false, error: toError(error) };
    }
  }

  async *pull(config: unknown, cursor: SourceCursor | null): AsyncIterable<SourceEvent> {
    const cfg = this.parse(config);
    const state = initialCursorOf(cursor);
    const filterFrom = state.mode === "incremental" ? state.filterFrom : null;
    let token = state.position.pageToken;
    let offset = state.position.offset;

    do {
      const body = (await this.request(cfg, token, filterFrom)) as Record<string, unknown> | null;
      const items = body === null || typeof body !== "object" ? undefined : body[cfg.itemsField];
      const next = body === null || typeof body !== "object" ? undefined : body[cfg.nextCursorField];
      if (!Array.isArray(items) || (next !== null && next !== undefined && typeof next !== "string")) {
        throw new SourceConnectorError("MALFORMED_RESPONSE", "La página no tiene la forma esperada");
      }
      const pendingEvents: SourceEvent[] = [];
      const rows: ReadRow[] = items.map((item, index) =>
        item !== null && typeof item === "object" && !Array.isArray(item)
          ? { ok: true, raw: item as Record<string, unknown> }
          : { ok: false, code: "MALFORMED_ROW", message: `Elemento ${index + 1} de la página no es un objeto` },
      );
      rows.forEach((entry, index) => {
        pendingEvents.push(classifyRow(offset + index + 1, entry, state, cfg.updatedAtField));
      });
      yield* pendingEvents;
      offset += rows.length;
      token = typeof next === "string" ? next : null;
      yield { kind: "batch", position: { offset, pageToken: token } };
    } while (token !== null);
  }
}

function toError(error: unknown): { code: string; message: string } {
  if (error instanceof SourceConnectorError) return { code: error.code, message: error.message };
  return { code: "CONNECTOR_FAILED", message: error instanceof Error ? error.message : String(error) };
}
