"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { Slug, ToolId } from "@agency/contracts";
import { deshabilitarHerramienta, habilitarHerramienta, NOMBRE_FUENTE } from "@agency/core";
import { adminGate, gateError } from "@/lib/secrets/admin";
import { strings } from "@/lib/strings";
import { depsDeGate } from "./deps";
import { activarFlujo, desactivarFlujo } from "./service";
import type { AccionEstado } from "./state";
import { mensajeDeError, rellenar } from "./view";

/*
 * Acciones de /agentes. Solo cambian lo que la pantalla permite: activar o desactivar el flujo activo
 * y habilitar o deshabilitar herramientas de solo lectura. Cada una vuelve a pasar adminGate
 * (sesión y `admin:manage`) y valida su entrada con Zod antes de tocar nada. Ninguna cambia la
 * configuración de agentes ni de flujos: eso es `pnpm agentes`.
 */

const T = strings.agentesPage;

const EntradaFlujo = z.object({ slug: Slug });
const EntradaHerramienta = z.object({
  fuente: z.string().regex(NOMBRE_FUENTE),
  herramienta: ToolId,
});
const EntradaVacia = z.object({});

function camposDe(formData: FormData): Record<string, unknown> {
  const salida: Record<string, unknown> = {};
  for (const [clave, valor] of formData.entries()) {
    if (typeof valor === "string") salida[clave] = valor;
  }
  return salida;
}

/** Activa un flujo publicado. Rechaza un flujo sin versión publicada (regla compartida con la CLI). */
export async function activarFlujoAction(_prev: AccionEstado, formData: FormData): Promise<AccionEstado> {
  const gate = await adminGate();
  if (gate.kind !== "ok") return { ok: false, error: gateError(gate) };
  const entrada = EntradaFlujo.safeParse(camposDe(formData));
  if (!entrada.success) return { ok: false, error: T.invalidInput };
  const { slug } = entrada.data;
  try {
    const { version } = await activarFlujo(depsDeGate(gate), slug);
    revalidatePath("/agentes");
    return { ok: true, detail: rellenar(T.flujos.activated, { slug, version }) };
  } catch (error) {
    return { ok: false, error: mensajeDeError(error, slug) };
  }
}

/** Desactiva el flujo activo: vuelve a responder el pipeline E9. */
export async function desactivarFlujoAction(_prev: AccionEstado, formData: FormData): Promise<AccionEstado> {
  const gate = await adminGate();
  if (gate.kind !== "ok") return { ok: false, error: gateError(gate) };
  if (!EntradaVacia.safeParse(camposDe(formData)).success) return { ok: false, error: T.invalidInput };
  try {
    await desactivarFlujo(depsDeGate(gate));
    revalidatePath("/agentes");
    return { ok: true, detail: T.flujos.deactivated };
  } catch (error) {
    return { ok: false, error: mensajeDeError(error) };
  }
}

/** Habilita una herramienta de solo lectura. Core rechaza las de escritura. */
export async function habilitarHerramientaAction(_prev: AccionEstado, formData: FormData): Promise<AccionEstado> {
  return cambiarHerramienta(formData, true);
}

/** Deshabilita una herramienta de una fuente. */
export async function deshabilitarHerramientaAction(_prev: AccionEstado, formData: FormData): Promise<AccionEstado> {
  return cambiarHerramienta(formData, false);
}

async function cambiarHerramienta(formData: FormData, habilitar: boolean): Promise<AccionEstado> {
  const gate = await adminGate();
  if (gate.kind !== "ok") return { ok: false, error: gateError(gate) };
  const entrada = EntradaHerramienta.safeParse(camposDe(formData));
  if (!entrada.success) return { ok: false, error: T.invalidInput };
  const { fuente, herramienta } = entrada.data;
  const deps = depsDeGate(gate);
  try {
    if (habilitar) {
      await habilitarHerramienta(deps.organizationId, fuente, herramienta, { tools: deps.tools });
    } else {
      await deshabilitarHerramienta(deps.organizationId, fuente, herramienta, { tools: deps.tools });
    }
    revalidatePath("/agentes");
    return { ok: true, detail: rellenar(habilitar ? T.herramientas.enabledDone : T.herramientas.disabledDone, { tool: herramienta }) };
  } catch (error) {
    return { ok: false, error: mensajeDeError(error) };
  }
}
