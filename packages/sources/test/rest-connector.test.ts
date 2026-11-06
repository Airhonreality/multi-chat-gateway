import { describe, expect, it } from "vitest";
import type { SourceCursor, SourceEvent } from "@agency/core";
import { PROVEEDOR_RECORDS, PROVEEDOR_UPDATED_AT_FIELD, RestApiConnector, createSimulatedRestApi } from "../src";

const BASE = "https://api.proveedor.example";
const config = (over: Record<string, unknown> = {}) => ({
  kind: "rest_api",
  baseUrl: BASE,
  path: "/v1/productos",
  pageSize: 2,
  updatedAtField: PROVEEDOR_UPDATED_AT_FIELD,
  ...over,
});

async function collect(it: AsyncIterable<SourceEvent>): Promise<SourceEvent[]> {
  const out: SourceEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

function sim(extra: Partial<Parameters<typeof createSimulatedRestApi>[0]> = {}) {
  return createSimulatedRestApi({ records: PROVEEDOR_RECORDS.map((r) => ({ ...r })), updatedAtField: PROVEEDOR_UPDATED_AT_FIELD, ...extra });
}

describe("RestApiConnector", () => {
  it("pagina por cursor opaco hasta agotar la API y confirma un lote por página", async () => {
    const api = sim();
    const connector = new RestApiConnector({ fetch: api.fetch });
    const events = await collect(connector.pull(config(), null));
    expect(api.calls).toHaveLength(3);
    expect(api.calls[1]).toContain("cursor=p%3A2");
    const rows = events.filter((e) => e.kind === "row");
    expect(rows.map((r) => (r.kind === "row" ? r.rowNumber : -1))).toEqual([1, 2, 3, 4, 5]);
    const batches = events.flatMap((e) => (e.kind === "batch" ? [e.position] : []));
    expect(batches).toEqual([
      { offset: 2, pageToken: "p:2" },
      { offset: 4, pageToken: "p:4" },
      { offset: 5, pageToken: null },
    ]);
  });

  it("incremental: pide solo lo posterior a la marca y filtra en cliente lo que llegue igual", async () => {
    const api = sim();
    const connector = new RestApiConnector({ fetch: api.fetch });
    const cursor: SourceCursor = {
      version: 1,
      mode: "incremental",
      passId: null,
      position: { offset: 0, pageToken: null },
      filterFrom: "2026-02-03T00:00:00.000Z",
      maxSeen: null,
    };
    const events = await collect(connector.pull(config(), cursor));
    expect(api.calls[0]).toContain("updated_since=2026-02-03T00%3A00%3A00.000Z");
    expect(events.filter((e) => e.kind === "row").map((r) => (r.kind === "row" ? r.raw.id : ""))).toEqual(["PV-4", "PV-5"]);
  });

  it("reanuda desde el token de página guardado", async () => {
    const api = sim();
    const connector = new RestApiConnector({ fetch: api.fetch });
    const cursor: SourceCursor = {
      version: 1,
      mode: "full",
      passId: "p",
      position: { offset: 2, pageToken: "p:2" },
      filterFrom: null,
      maxSeen: null,
    };
    const events = await collect(connector.pull(config(), cursor));
    expect(api.calls).toHaveLength(2);
    expect(events.find((e) => e.kind === "row")).toMatchObject({ rowNumber: 3 });
  });

  it("una fila con precio inválido no es un error de la API: llega como fila para el motor", async () => {
    const connector = new RestApiConnector({ fetch: sim().fetch });
    const events = await collect(connector.pull(config(), null));
    expect(events.filter((e) => e.kind === "row")).toHaveLength(5);
  });

  it("autentica con Bearer usando el secreto por referencia", async () => {
    const api = sim({ requiredBearer: "token-de-prueba" });
    const connector = new RestApiConnector({ fetch: api.fetch, secrets: { resolve: async () => "token-de-prueba" } });
    const events = await collect(connector.pull(config({ secretRef: "source.proveedor.token" }), null));
    expect(events.filter((e) => e.kind === "row")).toHaveLength(5);
  });

  it.each([
    ["401 credenciales", { failOnCall: [{ call: 1, status: 401 }] }, {}, "AUTH_FAILED", false],
    ["429 límite", { failOnCall: [{ call: 1, status: 429 }] }, {}, "UPSTREAM_UNAVAILABLE", true],
    ["500 del servidor", { failOnCall: [{ call: 1, status: 500 }] }, {}, "UPSTREAM_UNAVAILABLE", true],
  ] as const)("error de la API: %s", async (_label, opts, _x, code, retryable) => {
    const connector = new RestApiConnector({ fetch: sim(opts).fetch });
    await expect(collect(connector.pull(config(), null))).rejects.toMatchObject({ code, retryable });
  });

  it("error de red es reintentable y un secreto no resuelto no llama a la API", async () => {
    const failing = new RestApiConnector({
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
    });
    await expect(collect(failing.pull(config(), null))).rejects.toMatchObject({ code: "NETWORK", retryable: true });

    const api = sim();
    const noSecret = new RestApiConnector({ fetch: api.fetch, secrets: { resolve: async () => Promise.reject(new Error("x")) } });
    await expect(collect(noSecret.pull(config({ secretRef: "x" }), null))).rejects.toMatchObject({ code: "AUTH_UNAVAILABLE" });
    expect(api.calls).toHaveLength(0);
  });

  it("respuesta con forma inesperada es fatal", async () => {
    const connector = new RestApiConnector({
      fetch: async () => new Response(JSON.stringify({ otra: [] }), { status: 200 }),
    });
    await expect(collect(connector.pull(config(), null))).rejects.toMatchObject({ code: "MALFORMED_RESPONSE" });
  });

  it("configuración inválida se rechaza antes de llamar a la red", async () => {
    const api = sim();
    const connector = new RestApiConnector({ fetch: api.fetch });
    await expect(collect(connector.pull(config({ baseUrl: "no es url" }), null))).rejects.toMatchObject({ code: "INVALID_CONFIG" });
    expect(api.calls).toHaveLength(0);
  });
});
