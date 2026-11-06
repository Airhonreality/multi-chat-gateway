import { toNextJsHandler } from "better-auth/next-js";
import { NextResponse } from "next/server";
import { AuthNotConfiguredError, getLiveAuth } from "@/lib/auth/better-auth";
import { mockSessionEnabled } from "@/lib/auth/session";

/**
 * Rutas de Better Auth (inicio y cierre de sesión). Solo existen en live: en mock el usuario es fijo
 * y la ruta responde 404. Sin adaptador de base responde 503 en lugar de tocar la base.
 */
export const dynamic = "force-dynamic";

async function handle(request: Request, method: "GET" | "POST"): Promise<Response> {
  if (mockSessionEnabled(process.env)) return NextResponse.json({ error: { code: "NOT_FOUND" } }, { status: 404 });
  try {
    const auth = getLiveAuth({ AUTH_SECRET: process.env.AUTH_SECRET, APP_URL: process.env.APP_URL });
    const handlers = toNextJsHandler(auth);
    return method === "GET" ? handlers.GET(request as never) : handlers.POST(request as never);
  } catch (error) {
    if (error instanceof AuthNotConfiguredError) {
      return NextResponse.json({ error: { code: "AUTH_NOT_CONFIGURED", message: "Acceso no disponible" } }, { status: 503 });
    }
    throw error;
  }
}

export function GET(request: Request) {
  return handle(request, "GET");
}

export function POST(request: Request) {
  return handle(request, "POST");
}
