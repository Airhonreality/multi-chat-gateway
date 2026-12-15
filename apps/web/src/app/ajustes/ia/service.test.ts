import { describe, expect, it } from "vitest";
import type { SecretsAdminPort, SecretsPort } from "@agency/core";
import { fakeProvider, type RecordedCall } from "@/lib/ai/fake-provider";
import { AI_CONNECTIONS_KEY, AI_SETTING_KEY, aiConnectionSecretName, type AiConnection } from "./profiles";
import {
  createAiConnection,
  deleteAiConnection,
  listSavedConnectionModels,
  probeNewConnection,
  probeSavedConnection,
  readAiConnections,
  readAiSettings,
  resolveBaseUrl,
  saveAiSettings,
  type AiDeps,
  type AiInstancePort,
} from "./service";

/*
 * Servicio de conexiones de IA (service.ts). Sin base de datos ni red: el repositorio de ajustes, el
 * almacén de secretos y el proveedor son dobles. Comprobaciones clave: la clave llega al proveedor y
 * al almacén cifrado, pero nunca sale en un resultado, en un error ni en un ajuste.
 */

const KEY = "sk-or-v1-servicio-NO-REAL-0003";
const CTX = { organizationId: "org-1", membershipId: "mem-1" };

function fakeInstance(initial: Record<string, unknown> = {}) {
  const store = new Map<string, unknown>(Object.entries(initial));
  const profiles: Array<{ role: string; provider: string; model: string }> = [];
  const port: AiInstancePort = {
    async getSetting<T>(key: string) {
      return (store.has(key) ? store.get(key) : null) as T | null;
    },
    async setSetting(key: string, value: unknown) {
      store.set(key, value);
    },
    async addAiProfiles(_org, rows) {
      profiles.push(...rows);
    },
  };
  return { port, store, profiles };
}

function fakeSecrets() {
  const values = new Map<string, string>();
  const revoked: string[] = [];
  const admin: SecretsAdminPort = {
    async put(ref, plaintext) {
      values.set(ref.name, plaintext);
      return { replaced: false, fingerprint: "fp-1234", keyVersion: 1 };
    },
    async meta() {
      return null;
    },
    async revoke(ref) {
      revoked.push(ref.name);
      return values.delete(ref.name);
    },
  };
  const reader: SecretsPort = {
    async get(ref) {
      const value = values.get(ref.name);
      if (value === undefined) throw new Error(`Secreto no configurado: ${ref.name}`);
      return value;
    },
  };
  return { admin, reader, values, revoked };
}

function deps(opts: { instance?: ReturnType<typeof fakeInstance>; provider?: ReturnType<typeof fakeProvider>; secrets?: ReturnType<typeof fakeSecrets> } = {}) {
  const instance = opts.instance ?? fakeInstance();
  const provider = opts.provider ?? fakeProvider();
  const secrets = opts.secrets ?? fakeSecrets();
  const d: AiDeps = { instance: instance.port, secrets: secrets.admin, reader: secrets.reader, fetch: provider.fetch, timeoutMs: 1000 };
  return { d, instance, provider, secrets };
}

const SAVED: AiConnection = {
  id: "conn-1",
  name: "Principal",
  preset: "openrouter",
  baseUrl: "https://openrouter.ai/api/v1",
  secretName: aiConnectionSecretName("conn-1"),
  createdAt: "2026-12-15T00:00:00.000Z",
};

describe("resolveBaseUrl", () => {
  it("los presets usan su URL fija, ignorando lo que escriba el operador", () => {
    expect(resolveBaseUrl("deepseek", "https://otra.ejemplo")).toEqual({ ok: true, value: "https://api.deepseek.com" });
  });

  it("personalizado exige https, o http solo en localhost, y sin credenciales", () => {
    expect(resolveBaseUrl("personalizado", "http://ejemplo.com/v1").ok).toBe(false);
    expect(resolveBaseUrl("personalizado", "http://localhost:11434/v1")).toEqual({ ok: true, value: "http://localhost:11434/v1" });
    expect(resolveBaseUrl("personalizado", "https://ejemplo.com/v1/")).toEqual({ ok: true, value: "https://ejemplo.com/v1" });
    expect(resolveBaseUrl("personalizado", "https://usuario:clave@ejemplo.com").ok).toBe(false);
    expect(resolveBaseUrl("personalizado", "").ok).toBe(false);
  });
});

describe("createAiConnection", () => {
  it("prueba con el proveedor, guarda la clave cifrada y referencia el secreto en ajustes", async () => {
    const { d, instance, provider, secrets } = deps();
    const result = await createAiConnection(d, CTX, { name: " Principal ", preset: "openrouter", apiKey: KEY, testModel: "" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.connection.secretName).toBe(`ai.${result.connection.id}.api_key`);
    expect(secrets.values.get(result.connection.secretName)).toBe(KEY);
    expect(provider.calls.some((c: RecordedCall) => c.authorization === `Bearer ${KEY}`)).toBe(true);
    const saved = await readAiConnections(instance.port);
    expect(saved.map((c) => c.name)).toEqual(["Principal"]);
    // Nada de lo devuelto ni guardado en ajustes contiene la clave.
    expect(JSON.stringify(result)).not.toContain(KEY);
    expect(JSON.stringify([...instance.store.values()])).not.toContain(KEY);
  });

  it("si el proveedor rechaza la clave, no guarda nada y el mensaje no repite la clave", async () => {
    const provider = fakeProvider({ modelsStatus: 401, modelsBody: { error: { message: `bad key ${KEY}` } } });
    const { d, instance, secrets } = deps({ provider });
    const result = await createAiConnection(d, CTX, { name: "X", preset: "openrouter", apiKey: KEY });
    expect(result).toEqual({ ok: false, error: "El proveedor rechazó la clave." });
    expect(JSON.stringify(result)).not.toContain(KEY);
    expect(secrets.values.size).toBe(0);
    expect(instance.store.has(AI_CONNECTIONS_KEY)).toBe(false);
  });

  it("valida el formulario antes de llamar a nadie", async () => {
    const provider = fakeProvider();
    const { d } = deps({ provider });
    const result = await createAiConnection(d, CTX, { name: "", preset: "openrouter", apiKey: "" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.fields?.name).toBeTruthy();
    expect(result.fields?.apiKey).toBeTruthy();
    expect(provider.calls).toHaveLength(0);
  });

  it("un fallo de red no repite la clave en la respuesta", async () => {
    const provider = fakeProvider({ networkError: new Error(`conexión con ${KEY}`) });
    const { d } = deps({ provider });
    const result = await createAiConnection(d, CTX, { name: "X", preset: "openrouter", apiKey: KEY });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(KEY);
  });
});

describe("probeNewConnection", () => {
  it("prueba sin guardar nada", async () => {
    const { d, instance, secrets } = deps();
    const result = await probeNewConnection(d, { name: "X", preset: "openrouter", apiKey: KEY });
    expect(result.ok).toBe(true);
    expect(JSON.stringify(result)).not.toContain(KEY);
    expect(secrets.values.size).toBe(0);
    expect(instance.store.size).toBe(0);
  });
});

describe("conexiones guardadas", () => {
  it("probar usa la clave cifrada y no la devuelve", async () => {
    const secrets = fakeSecrets();
    secrets.values.set(SAVED.secretName, KEY);
    const instance = fakeInstance({ [AI_CONNECTIONS_KEY]: { connections: [SAVED] } });
    const { d, provider } = deps({ instance, secrets });
    const result = await probeSavedConnection(d, CTX, SAVED.id);
    expect(result.ok).toBe(true);
    expect(provider.calls.some((c) => c.authorization === `Bearer ${KEY}`)).toBe(true);
    expect(JSON.stringify(result)).not.toContain(KEY);
  });

  it("sin clave guardada, lo dice sin revelar detalles de cifrado", async () => {
    const instance = fakeInstance({ [AI_CONNECTIONS_KEY]: { connections: [SAVED] } });
    const { d } = deps({ instance });
    const result = await probeSavedConnection(d, CTX, SAVED.id);
    expect(result).toEqual({ ok: false, error: "No hay clave guardada para esta conexión." });
  });

  it("listar modelos devuelve la lista del proveedor, sin clave", async () => {
    const secrets = fakeSecrets();
    secrets.values.set(SAVED.secretName, KEY);
    const instance = fakeInstance({ [AI_CONNECTIONS_KEY]: { connections: [SAVED] } });
    const { d } = deps({ instance, secrets });
    const result = await listSavedConnectionModels(d, CTX, SAVED.id);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.models.map((m) => m.id)).toEqual(["vendor/alpha", "vendor/beta"]);
    expect(JSON.stringify(result)).not.toContain(KEY);
  });

  it("eliminar revoca el secreto y deja el motor en simulado si era la conexión activa", async () => {
    const secrets = fakeSecrets();
    secrets.values.set(SAVED.secretName, KEY);
    const instance = fakeInstance({
      [AI_CONNECTIONS_KEY]: { connections: [SAVED] },
      [AI_SETTING_KEY]: { connectionId: SAVED.id, models: { analyzer: "m", generator: "m", validator: "m" }, dailyBudgetUsd: 5 },
    });
    const { d } = deps({ instance, secrets });
    expect(await deleteAiConnection(d, CTX, SAVED.id)).toEqual({ ok: true });
    expect(secrets.revoked).toEqual([SAVED.secretName]);
    expect(await readAiConnections(instance.port)).toEqual([]);
    expect((await readAiSettings(instance.port)).connectionId).toBeNull();
  });
});

describe("saveAiSettings", () => {
  it("guarda solo el presupuesto cuando no hay conexión", async () => {
    const { d, instance } = deps();
    const result = await saveAiSettings(d, CTX, { dailyBudgetUsd: "7.5" });
    expect(result).toMatchObject({ ok: true, value: { connectionId: null, dailyBudgetUsd: 7.5 } });
    expect((await readAiSettings(instance.port)).dailyBudgetUsd).toBe(7.5);
  });

  it("rechaza una conexión que no existe", async () => {
    const { d } = deps();
    const result = await saveAiSettings(d, CTX, { connectionId: "nope", dailyBudgetUsd: "5" });
    expect(result.ok).toBe(false);
  });

  it("rechaza modelos sin conexión", async () => {
    const { d } = deps();
    const result = await saveAiSettings(d, CTX, { analyzer: "vendor/alpha", dailyBudgetUsd: "5" });
    expect(result).toMatchObject({ ok: false, error: "Elige una conexión para usar esos modelos." });
  });

  it("con conexión, guarda modelos por etapa y registra versiones de perfil", async () => {
    const instance = fakeInstance({ [AI_CONNECTIONS_KEY]: { connections: [SAVED] } });
    const { d, instance: wrapped } = deps({ instance });
    const result = await saveAiSettings(d, CTX, {
      connectionId: SAVED.id,
      analyzer: "vendor/alpha",
      generator: "",
      validator: "vendor/beta",
      dailyBudgetUsd: "5",
    });
    expect(result).toMatchObject({ ok: true, value: { connectionId: SAVED.id, models: { analyzer: "vendor/alpha", generator: null, validator: "vendor/beta" } } });
    expect(wrapped.profiles).toEqual([
      { role: "analyzer", provider: "openrouter", model: "vendor/alpha" },
      { role: "validator", provider: "openrouter", model: "vendor/beta" },
    ]);
  });

  it("un ajuste antiguo (forma anterior con provider y profile) se lee con valores por defecto", async () => {
    const instance = fakeInstance({ [AI_SETTING_KEY]: { provider: "anthropic", profile: "economico", dailyBudgetUsd: 3 } });
    const settings = await readAiSettings(instance.port);
    expect(settings).toMatchObject({ connectionId: null, dailyBudgetUsd: 3, models: { analyzer: null, generator: null, validator: null } });
  });
});
