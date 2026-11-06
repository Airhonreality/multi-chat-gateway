import { expect, test } from "@playwright/test";
import { decideAccess } from "../../src/lib/auth/guard";
import { AblyRealtimeError } from "@agency/realtime-ably";
import { createLogger, formatLogLine } from "../../src/lib/log/logger";
import { ablyAdapterOf, ablyErrorCode, parseRealtimeMode, realtimeFromEnv } from "../../src/lib/realtime/mode";
import { tokenScopeFor } from "../../src/lib/realtime/token-scope";

/* E6/E12 · adaptador de Ably: selección por REALTIME_MODE, ámbito del token y redacción.
   Funciones puras (sin servidor ni cuenta de Ably). La publicación y las capacidades del
   TokenRequest se prueban en packages/realtime-ably/test. */

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const CONV = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const FAKE_KEY = "fakeapp.fakekey:FAKE-SECRET-VALUE-0123456789";

test.describe("REALTIME_MODE", () => {
  test("(d) sin REALTIME_MODE o con sse: no hay adaptador, el contenedor usa su bus en proceso", () => {
    expect(parseRealtimeMode(undefined)).toBe("sse");
    expect(parseRealtimeMode("")).toBe("sse");
    expect(parseRealtimeMode("sse")).toBe("sse");
    expect(realtimeFromEnv("sse", { DATA_MODE: "live", ABLY_API_KEY: FAKE_KEY })).toBeUndefined();
  });

  test("valor desconocido falla al arrancar", () => {
    expect(() => parseRealtimeMode("websocket")).toThrow(/REALTIME_MODE/);
  });

  test("ably exige DATA_MODE=live y ABLY_API_KEY", () => {
    expect(() => realtimeFromEnv("ably", { DATA_MODE: "mock", ABLY_API_KEY: FAKE_KEY })).toThrow(/DATA_MODE=live/);
    expect(() => realtimeFromEnv("ably", { DATA_MODE: "live" })).toThrow(/ABLY_API_KEY/);
  });

  test("ably con live construye el adaptador y ablyAdapterOf lo reconoce", () => {
    const adapter = realtimeFromEnv("ably", { DATA_MODE: "live", ABLY_API_KEY: FAKE_KEY });
    expect(ablyAdapterOf(adapter)).toBe(adapter);
    expect(() => ablyAdapterOf({ publish: () => undefined })).toThrow(/adaptador de Ably/);
  });
});

test.describe("ámbito del token", () => {
  test("(b) sin parámetros: solo la organización de la sesión", () => {
    expect(tokenScopeFor(new URLSearchParams(), ORG)).toEqual({ ok: true, organizationId: ORG, conversationIds: [] });
  });

  test("(b) otra organización en la query: 403 con el mismo código que 'no existe'", () => {
    const scope = tokenScopeFor(new URLSearchParams({ organizationId: OTHER_ORG }), ORG);
    expect(scope).toMatchObject({ ok: false, status: 403, code: "CHANNEL_FORBIDDEN" });
  });

  test("(b) la misma organización en la query es válida", () => {
    expect(tokenScopeFor(new URLSearchParams({ organizationId: ORG }), ORG)).toMatchObject({ ok: true, organizationId: ORG });
  });

  test("conversationId debe ser UUID; sin comodines", () => {
    for (const bad of ["*", "conv:*", "../x", ""]) {
      expect(tokenScopeFor(new URLSearchParams({ conversationId: bad }), ORG)).toMatchObject({ ok: false, status: 400 });
    }
  });

  test("conversaciones repetidas se deduplican y se conservan las válidas", () => {
    const params = new URLSearchParams();
    params.append("conversationId", CONV);
    params.append("conversationId", CONV);
    expect(tokenScopeFor(params, ORG)).toEqual({ ok: true, organizationId: ORG, conversationIds: [CONV] });
  });

  test("demasiadas conversaciones: 400", () => {
    const params = new URLSearchParams();
    for (let i = 0; i < 51; i += 1) params.append("conversationId", `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    expect(tokenScopeFor(params, ORG)).toMatchObject({ ok: false, status: 400, code: "TOO_MANY_CONVERSATIONS" });
  });
});

test.describe("guardia de sesión", () => {
  test("(c) sin sesión: 401", () => {
    expect(decideAccess(null, "inbox:read")).toMatchObject({ allowed: false, status: 401, code: "UNAUTHENTICATED" });
  });
});

test.describe("redacción", () => {
  test("(e) un campo con la clave de Ably no llega a la línea de log", () => {
    const line = formatLogLine("error", "realtime.token_failed", { code: "TOKEN_FAILED", ablyApiKey: FAKE_KEY });
    expect(line).not.toContain("FAKE-SECRET-VALUE");
    expect(line).toContain("realtime.token_failed");
  });

  test("(e) el código de error del adaptador es lo único que pasa al log, sin el mensaje del proveedor", () => {
    const lines: string[] = [];
    const logger = createLogger((_level, line) => lines.push(line));
    const failure = new AblyRealtimeError("TOKEN_FAILED", "No se pudo emitir el token de Ably");
    logger.error("realtime.token_failed", { code: ablyErrorCode(failure) });
    expect(JSON.parse(lines[0]!)).toMatchObject({ level: "error", msg: "realtime.token_failed", code: "TOKEN_FAILED" });
    expect(ablyErrorCode(new Error(FAKE_KEY))).toBe("UNKNOWN");
    expect(lines.join("\n")).not.toContain("FAKE-SECRET-VALUE");
  });
});
