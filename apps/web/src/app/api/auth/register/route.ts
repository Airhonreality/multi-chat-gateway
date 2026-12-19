import { NextResponse } from "next/server";
import { getRuntime } from "@/lib/runtime";
import { crearPrimeraOrganizacion, primerUso, RegistroPrimerUsoInput } from "@/lib/first-use";
import { strings } from "@/lib/strings";
import { erroresPorCampo } from "@/app/registro/registro-errors";

const COPY = strings.auth;

/**
 * Primer uso (POST /api/auth/register). Crea la primera organización y su usuario propietario.
 * Solo mientras no exista ninguna organización: después responde 409 y no crea nada. No hay
 * invitaciones todavía, así que no hay otra forma de dar de alta usuarios desde la aplicación.
 */
export async function POST(request: Request): Promise<Response> {
  try {
    const estado = await primerUso();
    if (estado === "no_live") {
      return NextResponse.json({ error: "Registro no disponible en modo mock." }, { status: 400 });
    }
    if (estado === "con_organizacion") {
      return NextResponse.json({ error: COPY.organizationExists, code: "ORGANIZATION_EXISTS" }, { status: 409 });
    }

    const body: unknown = await request.json().catch(() => null);
    const parsed = RegistroPrimerUsoInput.safeParse(body);
    if (!parsed.success) {
      // `fieldErrors` asocia cada mensaje a su campo. `error` es un resumen corto (el cliente antiguo
      // lo mostraba tal cual); ya no concatena los mensajes.
      return NextResponse.json(
        { error: COPY.registerFieldsInvalid, fieldErrors: erroresPorCampo(parsed.error.issues) },
        { status: 400 },
      );
    }

    const runtime = await getRuntime();
    if (runtime.mode !== "live") {
      return NextResponse.json({ error: "Registro no disponible en modo mock." }, { status: 400 });
    }
    const resultado = await crearPrimeraOrganizacion(runtime.container.instance, parsed.data);
    if (!resultado.ok) {
      return NextResponse.json({ error: COPY.organizationExists, code: "ORGANIZATION_EXISTS" }, { status: 409 });
    }
    return NextResponse.json({ ok: true });
  } catch {
    // Sin detalles internos: pueden llevar rutas o fragmentos de configuración.
    return NextResponse.json({ error: COPY.registerFallback }, { status: 500 });
  }
}
