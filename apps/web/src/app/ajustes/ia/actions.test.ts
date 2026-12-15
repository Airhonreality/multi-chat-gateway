import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SecretsAdminPort } from "@agency/core";
import { fakeProvider } from "@/lib/ai/fake-provider";

/*
 * Acciones de /ajustes/ia. Se prueba el control de acceso (cada acción vuelve a pasar adminGate con
 * admin:manage) y que ninguna respuesta contiene la clave. El gate y el proveedor son dobles.
 */

const gate = vi.hoisted(() => ({ value: { kind: "anonymous" } as Record<string, unknown> }));
const provider = vi.hoisted(() => ({ fetch: null as unknown }));

vi.mock("@/lib/secrets/admin", () => ({
  adminGate: async () => gate.value,
  gateError: () => "No tienes permiso para esta acción.",
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/ai/adapter", () => ({
  globalFetch: (url: string, init: unknown) => (provider.fetch as (u: string, i: unknown) => Promise<Response>)(url, init),
}));

import { deleteAiConnectionAction, saveAiConnectionAction, saveAiSettingsAction } from "./actions";

const KEY = "sk-or-v1-accion-NO-REAL-0004";

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [k, v] of Object.entries(values)) data.set(k, v);
  return data;
}

function okGate() {
  const stored = new Map<string, unknown>();
  const put = { calls: 0 };
  const secrets: SecretsAdminPort = {
    async put() {
      put.calls += 1;
      return { replaced: false, fingerprint: "fp-acc", keyVersion: 1 };
    },
    async meta() {
      return null;
    },
    async revoke() {
      return true;
    },
  };
  gate.value = {
    kind: "ok",
    session: { organizationId: "org-1", membershipId: "mem-1" },
    container: {
      instance: {
        async getSetting(key: string) {
          return stored.has(key) ? stored.get(key) : null;
        },
        async setSetting(key: string, value: unknown) {
          stored.set(key, value);
        },
        async addAiProfiles() {
          return undefined;
        },
      },
      secretsPort: { async get() { throw new Error("sin clave"); } },
    },
    secrets,
    probes: {},
  };
  return { put };
}

beforeEach(() => {
  gate.value = { kind: "anonymous" };
});

describe("control de acceso de /ajustes/ia", () => {
  it("sin sesión: la alta de conexión no toca el proveedor ni el almacén", async () => {
    const p = fakeProvider();
    provider.fetch = p.fetch;
    const result = await saveAiConnectionAction({ ok: false }, form({ intent: "save", name: "X", preset: "openrouter", apiKey: KEY }));
    expect(result).toEqual({ ok: false, error: "No tienes permiso para esta acción." });
    expect(p.calls).toHaveLength(0);
  });

  it("sesión sin admin:manage: ajustes y borrado devuelven el mismo error", async () => {
    gate.value = { kind: "forbidden" };
    const settings = await saveAiSettingsAction({ ok: false }, form({ dailyBudgetUsd: "5" }));
    const removed = await deleteAiConnectionAction({ ok: false }, form({ connectionId: "x" }));
    expect(settings.ok).toBe(false);
    expect(removed.ok).toBe(false);
    expect(settings.error).toBe("No tienes permiso para esta acción.");
  });

  it("con permiso, guardar la conexión devuelve id y huella, sin la clave", async () => {
    const p = fakeProvider();
    provider.fetch = p.fetch;
    const { put } = okGate();
    const result = await saveAiConnectionAction({ ok: false }, form({ intent: "save", name: "Principal", preset: "openrouter", apiKey: KEY }));
    expect(result.ok).toBe(true);
    expect(result.connectionId).toBeTruthy();
    expect(result.fingerprint).toBe("fp-acc");
    expect(put.calls).toBe(1);
    expect(JSON.stringify(result)).not.toContain(KEY);
  });

  it("con permiso, probar sin guardar no escribe en el almacén", async () => {
    const p = fakeProvider();
    provider.fetch = p.fetch;
    const { put } = okGate();
    const result = await saveAiConnectionAction({ ok: false }, form({ intent: "probe", name: "X", preset: "openrouter", apiKey: KEY }));
    expect(result.ok).toBe(true);
    expect(put.calls).toBe(0);
    expect(JSON.stringify(result)).not.toContain(KEY);
  });
});
