import type { NextRequest } from "next/server";
import { serve } from "inngest/next";
import { inngest, functions } from "@/lib/inngest/functions";
import { guardInngestRequest } from "@/lib/auth/inngest-guard";
import { correlatedRoute } from "@/lib/log/http";

/**
 * Ruta de Inngest. En live solo atiende peticiones firmadas con INNGEST_SIGNING_KEY (E12, hallazgo
 * B); en mock queda abierta. La guarda está en lib/auth/inngest-guard.ts.
 *
 * Correlación de jobs (E13): cada invocación HTTP de Inngest tiene su `correlation_id` (cabecera del
 * proxy). Un job con varios pasos produce varias invocaciones; todas llevan `inngest_run_id`, que
 * permite unirlas en los logs. El campo se toma del cuerpo (`ctx.run_id`) de forma best effort.
 */
const handlers = serve({ client: inngest, functions });

async function inngestRunId(request: NextRequest): Promise<Record<string, unknown>> {
  if (request.method !== "POST") return {};
  try {
    const body = (await request.clone().json()) as { ctx?: { run_id?: unknown } } | null;
    const runId = body?.ctx?.run_id;
    return typeof runId === "string" && runId.length <= 128 ? { inngest_run_id: runId } : {};
  } catch {
    return {};
  }
}

export const GET = correlatedRoute(
  "/api/inngest",
  (request, context) => guardInngestRequest(request, process.env, handlers.GET, context),
  { extraFields: inngestRunId },
);

export const POST = correlatedRoute(
  "/api/inngest",
  (request, context) => guardInngestRequest(request, process.env, handlers.POST, context),
  { extraFields: inngestRunId },
);

export const PUT = correlatedRoute(
  "/api/inngest",
  (request, context) => guardInngestRequest(request, process.env, handlers.PUT, context),
  { extraFields: inngestRunId },
);
