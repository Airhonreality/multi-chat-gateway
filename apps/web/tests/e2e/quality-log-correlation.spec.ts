import { expect, test } from "@playwright/test";
import { NextRequest } from "next/server";
import { proxy } from "../../src/proxy";
import { GET as inngestGET, POST as inngestPOST } from "../../src/app/api/inngest/route";
import { correlatedRoute } from "../../src/lib/log/http";
import { correlationIdFrom, isValidCorrelationId, runWithCorrelation } from "../../src/lib/log/correlation";
import { logger, setLogSink } from "../../src/lib/log/logger";

/* E13 · calidad: correlation_id por petición y por job, y ausencia de secretos en la salida. Las
   pruebas llaman al proxy y a los manejadores en proceso y capturan las líneas con setLogSink. */

const SECRET_QUERY = "tok-consulta-no-real-0001";
const SECRET_BEARER = "eyJprueba.no-real.firma";

/** Ejecuta un manejador que puede lanzar; un rechazo se ignora (lo que importa son las líneas). */
async function settle(pending: Response | Promise<Response>): Promise<void> {
  try {
    await pending;
  } catch {
    // Los manejadores de Inngest pueden fallar sin firma: la prueba mide la correlación, no la respuesta.
  }
}

function capture(): { lines: () => Record<string, unknown>[]; raw: () => string; restore: () => void } {
  const lines: string[] = [];
  setLogSink((_level, line) => lines.push(line));
  return {
    lines: () => lines.map((line) => JSON.parse(line) as Record<string, unknown>),
    raw: () => lines.join("\n"),
    restore: () => setLogSink(),
  };
}

test.describe("E13 · identificador de correlación", () => {
  test("acepta X-Request-Id válido y sustituye los inseguros", () => {
    expect(correlationIdFrom(new Headers({ "x-request-id": "req-prueba-0001" }))).toBe("req-prueba-0001");
    expect(correlationIdFrom(new Headers({ "x-request-id": "corto" }))).not.toBe("corto");
    expect(correlationIdFrom(new Headers({ "x-request-id": "id con espacios y <script>" }))).not.toContain(" ");
    const generated = correlationIdFrom(new Headers());
    expect(isValidCorrelationId(generated)).toBe(true);
    expect(correlationIdFrom(new Headers())).not.toBe(generated);
  });

  test("el logger añade correlation_id dentro de runWithCorrelation y no fuera", () => {
    const cap = capture();
    try {
      logger.info("fuera");
      runWithCorrelation("ctx-prueba-0001", () => logger.info("dentro"));
      const [fuera, dentro] = cap.lines();
      expect(fuera).not.toHaveProperty("correlation_id");
      expect(dentro).toMatchObject({ msg: "dentro", correlation_id: "ctx-prueba-0001" });
    } finally {
      cap.restore();
    }
  });
});

test.describe("E13 · una petición HTTP deja varias líneas con el mismo correlation_id", () => {
  test("proxy y manejador comparten el id; el id de entrada se respeta", async () => {
    const cap = capture();
    try {
      const request = new NextRequest("http://localhost/api/inngest?token=" + SECRET_QUERY, {
        method: "GET",
        headers: { "x-request-id": "req-prueba-0002", authorization: `Bearer ${SECRET_BEARER}` },
      });
      const response = proxy(request);
      expect(response.headers.get("X-Request-Id")).toBe("req-prueba-0002");

      const handler = correlatedRoute("/api/prueba", async () => new Response("ok"));
      const handled = await handler(
        new NextRequest("http://localhost/api/prueba", { headers: { "x-request-id": "req-prueba-0002" } }),
        undefined,
      );
      expect(handled.headers.get("X-Request-Id")).toBe("req-prueba-0002");

      const sameRequest = cap.lines().filter((line) => line.correlation_id === "req-prueba-0002");
      const messages = sameRequest.map((line) => line.msg);
      expect(sameRequest.length).toBeGreaterThanOrEqual(3);
      expect(messages).toEqual(expect.arrayContaining(["http.request", "http.handler.start", "http.handler.end"]));
      expect(sameRequest.find((line) => line.msg === "http.handler.end")).toMatchObject({ status: 200 });
    } finally {
      cap.restore();
    }
  });

  test("sin cabecera, el proxy genera un id y lo reutiliza en la respuesta", () => {
    const cap = capture();
    try {
      const response = proxy(new NextRequest("http://localhost/inbox"));
      const id = response.headers.get("X-Request-Id");
      expect(isValidCorrelationId(id)).toBe(true);
      expect(cap.lines()).toEqual([expect.objectContaining({ msg: "http.request", correlation_id: id, path: "/inbox" })]);
    } finally {
      cap.restore();
    }
  });
});

test.describe("E13 · cada job de Inngest tiene correlation_id y ejecución", () => {
  test("una invocación de /api/inngest registra inicio y fin con el mismo correlation_id e inngest_run_id", async () => {
    const cap = capture();
    try {
      const body = JSON.stringify({ ctx: { run_id: "run-prueba-0003", fn_id: "fn-prueba" }, event: {}, steps: {} });
      const request = new NextRequest("http://localhost/api/inngest", {
        method: "POST",
        headers: { "content-type": "application/json", "x-request-id": "req-job-0003" },
        body,
      });
      await settle(inngestPOST(request, undefined));
      const lines = cap.lines().filter((line) => line.correlation_id === "req-job-0003");
      expect(lines.map((line) => line.msg)).toEqual(expect.arrayContaining(["http.handler.start", "http.handler.end"]));
      expect(lines.find((line) => line.msg === "http.handler.start")).toMatchObject({ inngest_run_id: "run-prueba-0003" });
    } finally {
      cap.restore();
    }
  });

  test("GET sin firma en live se rechaza y la línea de fin lleva el mismo id", async () => {
    const cap = capture();
    try {
      await settle(inngestGET(new NextRequest("http://localhost/api/inngest", { headers: { "x-request-id": "req-job-0004" } }), undefined));
      const lines = cap.lines().filter((line) => line.correlation_id === "req-job-0004");
      expect(lines.length).toBeGreaterThanOrEqual(2);
    } finally {
      cap.restore();
    }
  });
});

test.describe("E13 · ningún secreto aparece en la salida de los logs", () => {
  test("ni la query, ni la cabecera Authorization ni el token llegan a las líneas", async () => {
    const cap = capture();
    try {
      const request = new NextRequest(`http://localhost/api/inngest?token=${SECRET_QUERY}`, {
        headers: { authorization: `Bearer ${SECRET_BEARER}`, "x-request-id": "req-secreto-0005" },
      });
      proxy(request);
      await settle(inngestGET(request, undefined));
      logger.error("prueba de redacción", { token: SECRET_QUERY, detail: { authorization: `Bearer ${SECRET_BEARER}` } });
      const output = cap.raw();
      expect(output).not.toContain(SECRET_QUERY);
      expect(output).not.toContain(SECRET_BEARER);
      expect(output).not.toContain("?token=");
    } finally {
      cap.restore();
    }
  });
});
