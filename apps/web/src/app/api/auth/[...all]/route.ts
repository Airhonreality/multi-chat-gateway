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

/**
 * Better Auth responde 400 INVALID_EMAIL cuando el correo no tiene formato válido, antes de mirar la
 * base. Eso revelaría qué formatos se aceptan y distinguiría el caso de un correo bien formado que no
 * existe. Igual que cualquier credencial incorrecta, se responde 401 con el mismo código y mensaje.
 */
const SIGN_IN_EMAIL_PATH = "/api/auth/sign-in/email";

async function unifyInvalidEmailAsCredentials(request: Request, response: Response): Promise<Response> {
  if (response.status !== 400 || new URL(request.url).pathname !== SIGN_IN_EMAIL_PATH) return response;
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => null);
  const code = (body as { code?: unknown } | null)?.code;
  if (code !== "INVALID_EMAIL") return response;
  return NextResponse.json(
    { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" },
    { status: 401 },
  );
}

/**
 * El alta pública por HTTP está cerrada: los operadores se invitan desde Ajustes (D-02) y el primer
 * usuario se crea en /registro. Sin esto, cualquiera podría crear una cuenta de Better Auth sin membresía.
 * El caso de uso de pruebas sigue llamando a la API directamente, que no pasa por esta ruta.
 */
function isPublicSignUp(request: Request): boolean {
  return request.method === "POST" && new URL(request.url).pathname.startsWith("/api/auth/sign-up");
}

async function handle(request: Request, method: "GET" | "POST"): Promise<Response> {
  if (mockSessionEnabled(process.env)) return NextResponse.json({ error: { code: "NOT_FOUND" } }, { status: 404 });
  if (isPublicSignUp(request)) return NextResponse.json({ error: { code: "NOT_FOUND" } }, { status: 404 });
  try {
    const { auth } = await liveAuthentication();
    const handlers = toNextJsHandler(auth);
    if (method === "GET") return handlers.GET(request as never);
    const response = await handlers.POST(request as never);
    return await unifyInvalidEmailAsCredentials(request, response);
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
