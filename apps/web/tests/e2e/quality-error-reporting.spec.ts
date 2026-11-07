import { expect, test } from "@playwright/test";
import {
  getErrorReporter,
  initErrorReporting,
  type ErrorReportingClient,
} from "../../src/lib/log/error-reporting";
import { setLogSink } from "../../src/lib/log/logger";

/* E13 · calidad: reporte de errores opcional. Sin SENTRY_DSN no se carga el SDK ni se envía nada.
   Con una DSN de prueba falsa se llama al cliente inyectado, y el valor de la DSN no aparece en logs. */

const FAKE_DSN = "https://clave-publica-falsa@sentry.invalid/1234";

function fakeClient() {
  const calls: { init: unknown[]; captured: unknown[][] } = { init: [], captured: [] };
  const client: ErrorReportingClient = {
    init: (options) => {
      calls.init.push(options);
    },
    captureException: (...args: unknown[]) => {
      calls.captured.push(args);
      return undefined;
    },
  };
  return { client, calls };
}

test.describe("E13 · reporte de errores opcional", () => {
  test("sin SENTRY_DSN: el SDK no se carga, no hay envío y el arranque no falla", async () => {
    let loaded = 0;
    const reporter = await initErrorReporting({ SENTRY_DSN: "   " }, async () => {
      loaded += 1;
      throw new Error("no debería cargarse");
    });
    expect(loaded).toBe(0);
    expect(reporter.enabled).toBe(false);
    expect(() => getErrorReporter().captureException(new Error("nada debe enviarse"))).not.toThrow();
  });

  test("con DSN de prueba: init con la DSN, captura al cliente inyectado y la DSN no aparece en logs", async () => {
    const lines: string[] = [];
    setLogSink((_level, line) => lines.push(line));
    try {
      const { client, calls } = fakeClient();
      const reporter = await initErrorReporting({ SENTRY_DSN: FAKE_DSN, NODE_ENV: "production" }, async () => client);
      expect(reporter.enabled).toBe(true);
      expect(calls.init).toHaveLength(1);
      expect(calls.init[0]).toMatchObject({ dsn: FAKE_DSN, sendDefaultPii: false, tracesSampleRate: 0 });

      getErrorReporter().captureException(new Error("fallo de prueba"), { path: "/api/prueba", token: "tok-no-real-9" });
      expect(calls.captured).toHaveLength(1);
      expect(JSON.stringify(calls.captured[0])).not.toContain("tok-no-real-9");

      const beforeSend = (calls.init[0] as { beforeSend: (event: unknown) => unknown }).beforeSend;
      expect(JSON.stringify(beforeSend({ message: "x", request: { headers: { authorization: "Bearer abc.def" } } }))).not.toContain("abc.def");

      expect(lines.join("\n")).not.toContain("clave-publica-falsa");
    } finally {
      setLogSink();
    }
  });

  test("si la inicialización del SDK falla, el reporte queda desactivado y solo se registra el nombre del error", async () => {
    const lines: string[] = [];
    setLogSink((_level, line) => lines.push(line));
    try {
      const reporter = await initErrorReporting({ SENTRY_DSN: FAKE_DSN }, async () => {
        throw Object.assign(new TypeError(`DSN inválida ${FAKE_DSN}`), {});
      });
      expect(reporter.enabled).toBe(false);
      const output = lines.join("\n");
      expect(output).toContain("error_reporting.init_failed");
      expect(output).not.toContain("clave-publica-falsa");
    } finally {
      setLogSink();
    }
  });
});
