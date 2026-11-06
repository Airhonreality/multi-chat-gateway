import type { NextRequest } from "next/server";
import { serve } from "inngest/next";
import { inngest, functions } from "@/lib/inngest/functions";
import { guardInngestRequest } from "@/lib/auth/inngest-guard";

/**
 * Ruta de Inngest. En live solo atiende peticiones firmadas con INNGEST_SIGNING_KEY (E12, hallazgo
 * B); en mock queda abierta. La guarda está en lib/auth/inngest-guard.ts.
 */
const handlers = serve({ client: inngest, functions });

export function GET(request: NextRequest, context: unknown) {
  return guardInngestRequest(request, process.env, handlers.GET, context);
}

export function POST(request: NextRequest, context: unknown) {
  return guardInngestRequest(request, process.env, handlers.POST, context);
}

export function PUT(request: NextRequest, context: unknown) {
  return guardInngestRequest(request, process.env, handlers.PUT, context);
}
