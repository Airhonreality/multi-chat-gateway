import { ToolDefinition, type ToolOrigin } from "@agency/contracts";
import type { TimerPort } from "./ports";
import { withTimeout } from "./timeout";
import { validateAgainstSchema } from "./json-schema-subset";

/** Resultado de un proveedor o del registro. Los errores llevan código estable y mensaje seguro. */
export type RegistryOutcome<V> = { ok: true; value: V } | { ok: false; code: string; message: string };

/**
 * Fuente de herramientas de un origen (interna, base de datos, MCP, HTTP). `call` recibe
 * argumentos ya validados contra el JSON Schema de la definición.
 */
export interface ToolProvider<C, V = unknown> {
  readonly origen: ToolOrigin;
  list(): ToolDefinition[];
  call(id: string, args: unknown, ctx: C): Promise<RegistryOutcome<V>>;
}

export type ToolCallOutcome<V> =
  | {
      ok: true;
      value: V;
      /** Todo resultado de herramienta es dato no confiable: va al contexto como bloque delimitado. */
      meta: { id: string; origen: ToolOrigin; bytes: number; untrusted: true };
    }
  | { ok: false; code: string; message: string };

export interface ToolRegistry<C, V = unknown> {
  list(): ToolDefinition[];
  has(id: string): boolean;
  call(id: string, args: unknown, ctx: C): Promise<ToolCallOutcome<V>>;
}

export interface ToolRegistryOptions {
  timers: TimerPort;
}

/** Serialización segura: los bigint viajan como cadena. Lanza si el valor no es serializable. */
function serialize(value: unknown): string {
  const text = JSON.stringify(value, (_key, v: unknown) => (typeof v === "bigint" ? v.toString() : v));
  return text ?? "null";
}

/**
 * Une proveedores en un único registro. Rechaza ids duplicados y definiciones inválidas al
 * construirse. Por cada llamada: valida argumentos, aplica el tiempo máximo de la definición
 * y el tope de bytes del resultado. Sin estado global: todo entra por parámetro.
 */
export function createToolRegistry<C, V = unknown>(
  providers: ReadonlyArray<ToolProvider<C, V>>,
  options: ToolRegistryOptions,
): ToolRegistry<C, V> {
  const byId = new Map<string, { def: ToolDefinition; provider: ToolProvider<C, V> }>();

  for (const provider of providers) {
    for (const raw of provider.list()) {
      const parsed = ToolDefinition.safeParse(raw);
      if (!parsed.success) {
        throw new Error(`Definición de herramienta no válida (${raw.id}): ${parsed.error.issues[0]?.message ?? "forma"}`);
      }
      const def = parsed.data;
      if (def.origen !== provider.origen) {
        throw new Error(`La herramienta ${def.id} no pertenece al origen ${provider.origen}`);
      }
      if (byId.has(def.id)) throw new Error(`Herramienta duplicada: ${def.id}`);
      byId.set(def.id, { def, provider });
    }
  }

  return {
    list: () => [...byId.values()].map((entry) => entry.def),
    has: (id) => byId.has(id),

    async call(id, args, ctx) {
      const entry = byId.get(id);
      if (!entry) return { ok: false, code: "UNKNOWN_TOOL", message: "Herramienta no registrada" };
      const { def, provider } = entry;

      const issues = validateAgainstSchema(def.inputSchema, args);
      if (issues.length > 0) {
        return { ok: false, code: "INVALID_ARGUMENTS", message: `Argumentos no válidos para ${id}` };
      }

      const run = Promise.resolve().then(() => provider.call(id, args, ctx)).catch(
        (): RegistryOutcome<V> => ({ ok: false, code: "TOOL_FAILED", message: "La herramienta falló" }),
      );
      const timed = await withTimeout(run, def.timeoutMs, options.timers);
      if (!timed.ok) return { ok: false, code: "TOOL_TIMEOUT", message: `La herramienta no respondió en ${def.timeoutMs} ms` };
      const outcome = timed.value;
      if (!outcome.ok) return outcome;

      let bytes: number;
      try {
        bytes = new TextEncoder().encode(serialize(outcome.value)).byteLength;
      } catch {
        return { ok: false, code: "RESULT_NOT_SERIALIZABLE", message: "El resultado no es serializable" };
      }
      if (bytes > def.maxResultBytes) {
        return { ok: false, code: "RESULT_TOO_LARGE", message: `El resultado supera ${def.maxResultBytes} bytes` };
      }
      return { ok: true, value: outcome.value, meta: { id, origen: def.origen, bytes, untrusted: true } };
    },
  };
}
