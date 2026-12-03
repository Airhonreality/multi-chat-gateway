import { toNextJsHandler } from "better-auth/next-js";
import { NextResponse } from "next/server";
import { AuthNotConfiguredError, liveAuthentication } from "@/lib/auth/better-auth";
import { mockSessionEnabled } from "@/lib/auth/session";
import { logger } from "@/lib/log/logger";

/**
 * Rutas de Better Auth (inicio y cierre de sesión). Solo existen en live: en mock el usuario es fijo
 * y la ruta responde 404. Sin configuración de Better Auth o con la base no disponible responde 503 (registrado).
 */
export const dynamic = "force-dynamic";

async function handle(request: Request, method: "GET" | "POST"): Promise<Response> {
  if (mockSessionEnabled(process.env)) return NextResponse.json({ error: { code: "NOT_FOUND" } }, { status: 404 });
  try {
    const { auth } = await liveAuthentication();
    const handlers = toNextJsHandler(auth);
    return method === "GET" ? handlers.GET(request as never) : handlers.POST(request as never);
  } catch (error) {
    // Configuración incompleta o base no disponible: el acceso no está disponible (503), sin detalles al cliente.
    const notConfigured = error instanceof AuthNotConfiguredError;
    logger.error("auth.route_unavailable", {
      reason: notConfigured ? "not_configured" : "error",
      message: error instanceof Error ? error.message : String(error),
    });
    // `reason` distingue la causa para el formulario sin exponer detalles internos.
    return NextResponse.json(
      { error: { code: "AUTH_NOT_CONFIGURED", reason: notConfigured ? "not_configured" : "database", message: "Acceso no disponible" } },
      { status: 503 },
    );
  }
}

export function GET(request: Request) {
  return handle(request, "GET");
}

export function POST(request: Request) {
  return handle(request, "POST");
}
