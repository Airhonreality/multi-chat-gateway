import { NextResponse } from "next/server";
import { z } from "zod";
import { getRuntime } from "@/lib/runtime";
import { liveAuthFor } from "@/lib/auth/better-auth";
import { organizations, memberships } from "@agency/db";
import { randomUUID } from "node:crypto";

const RegisterSchema = z.object({
  email: z.string().email("Email inválido."),
  password: z.string().min(12, "La contraseña debe tener al menos 12 caracteres."),
  name: z.string().min(2, "El nombre debe tener al menos 2 caracteres."),
  organizationName: z.string().min(2, "El nombre de la organización debe tener al menos 2 caracteres."),
});

export async function POST(request: Request): Promise<Response> {
  let runtime;
  try {
    runtime = await getRuntime();
    if (runtime.mode !== "live") {
      return NextResponse.json({ error: "Registro no disponible en modo mock." }, { status: 400 });
    }
    const { auth } = liveAuthFor(runtime.container, {
      AUTH_SECRET: process.env.AUTH_SECRET,
      APP_URL: process.env.APP_URL,
    });

    const body = await request.json();
    const parsed = RegisterSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues.map((i) => i.message).join(", ") }, { status: 400 });
    }
    const { email, password, name, organizationName } = parsed.data;

    // Crear usuario y cuenta de credencial en Better Auth.
    const result = await auth.api.signUpEmail({ body: { email, password, name }, asResponse: false });
    const userId = result.user.id;

    // Buscar o crear la organización (carga simple: pocas organizaciones por instancia).
    const db = runtime.container.client.db;
    const allOrgs = await db.select().from(organizations);
    const org = allOrgs.find((o) => o.name === organizationName);

    let organizationId: string;
    if (org) {
      organizationId = org.id;
    } else {
      const [created] = await db
        .insert(organizations)
        .values({ id: randomUUID(), name: organizationName, timezone: "UTC" })
        .returning({ id: organizations.id });
      organizationId = created.id;
    }

    // Verificar si ya hay un owner en esta organización.
    const allMemberships = await db.select().from(memberships);
    const existingOwner = allMemberships.find(
      (m) => m.organizationId === organizationId && m.role === "owner",
    );

    const role = existingOwner ? "agent" : "owner";

    await db.insert(memberships).values({
      id: randomUUID(),
      organizationId,
      userId,
      role,
      status: "active",
    });

    return NextResponse.json({ ok: true, role });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Error al crear la cuenta." }, { status: 500 });
  }
}
