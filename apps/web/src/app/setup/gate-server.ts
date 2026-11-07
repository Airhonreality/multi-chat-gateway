import { cookies } from "next/headers";
import { SETUP_GATE_COOKIE, verifyGate } from "./access";

/** ¿Hay una autorización vigente del asistente en esta petición? Sin SETUP_TOKEN, nunca. */
export async function setupGateOpen(): Promise<boolean> {
  const token = process.env.SETUP_TOKEN;
  if (!token) return false;
  const jar = await cookies();
  return verifyGate(token, jar.get(SETUP_GATE_COOKIE)?.value, Date.now());
}
