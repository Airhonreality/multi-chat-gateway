import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getRuntime } from "@/lib/runtime";
import { buildInboxView } from "@/lib/inbox-view";
import { applyUiState, parseUiState } from "@/lib/inbox-ui-states";
import { decideAccess } from "@/lib/auth/guard";
import { resolveSession } from "@/lib/auth/session";
import { InboxMockPage } from "./inbox-mock-page";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * Bandeja en modo mock. Los datos salen del contenedor de packages/mock, cuyo escenario fija
 * MOCK_SCENARIO al arrancar. ?ui=<valor> solo cambia la interfaz (carga, error, etc.).
 *
 * Guarda (E12, hallazgo B): sin sesión de aplicación con `inbox:read` se redirige a /acceso. En mock
 * la sesión es el usuario fijo (solo DATA_MODE=mock y NODE_ENV!=production); en live, Better Auth.
 * La redirección ocurre antes de tocar el runtime, así que en live no se intenta cargar el contenedor.
 */
export default async function Page({ searchParams }: { searchParams: SearchParams }) {
  const session = await resolveSession(process.env, await headers());
  if (!decideAccess(session, "inbox:read").allowed) redirect("/acceso?next=/inbox");

  const params = await searchParams;
  const ui = parseUiState(params.ui);
  const { container } = await getRuntime();
  const view = applyUiState(await buildInboxView(container, null), ui);
  return <InboxMockPage initial={view} ui={ui} />;
}
