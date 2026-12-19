import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getRuntime } from "@/lib/runtime";
import { buildInboxView } from "@/lib/inbox-view";
import { applyUiState, parseUiState } from "@/lib/inbox-ui-states";
import { decideAccess } from "@/lib/auth/guard";
import { resolveSession } from "@/lib/auth/session";
import { mostrarAvisoSinPermiso } from "@/lib/permiso-redireccion";
import { strings } from "@/lib/strings";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { InboxMockPage } from "./inbox-mock-page";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * Bandeja. Los datos salen del contenedor del modo activo (mock: packages/mock; live: Postgres real
 * por DATABASE_URL, packages/db). En mock, MOCK_SCENARIO fija el escenario al arrancar.
 * ?ui=<valor> solo cambia la interfaz (carga, error, etc.).
 *
 * Guarda (E12, hallazgo B): sin sesión de aplicación con `inbox:read` se redirige a /acceso. En mock
 * la sesión es el usuario fijo (solo DATA_MODE=mock y NODE_ENV!=production); en live, Better Auth.
 * La redirección ocurre antes de tocar el runtime: sin sesión no se abre la base.
 */
export default async function Page({ searchParams }: { searchParams: SearchParams }) {
  const session = await resolveSession(process.env, await headers());
  if (!session || !decideAccess(session, "inbox:read").allowed) redirect("/acceso?next=/inbox");

  const params = await searchParams;
  const ui = parseUiState(params.ui);
  const { container } = await getRuntime();
  // La organización es la de la sesión: en mock es la demo; en live, la de la membresía del usuario.
  const view = applyUiState(await buildInboxView(container, null, session.organizationId), ui);
  // Llegada desde una sección sin permiso (NAV-03, CG-30): aviso explícito en la bandeja.
  const sinPermiso = mostrarAvisoSinPermiso(params.motivo);
  return (
    <>
      {sinPermiso ? (
        <Alert variant="warning" className="mb-4">
          <AlertDescription>{strings.inbox.sinPermiso}</AlertDescription>
        </Alert>
      ) : null}
      <InboxMockPage initial={view} ui={ui} />
    </>
  );
}
