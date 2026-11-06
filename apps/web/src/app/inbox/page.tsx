import { getRuntime } from "@/lib/runtime";
import { buildInboxView } from "@/lib/inbox-view";
import { applyUiState, parseUiState } from "@/lib/inbox-ui-states";
import { InboxMockPage } from "./inbox-mock-page";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * Bandeja en modo mock. Los datos salen del contenedor de packages/mock, cuyo escenario fija
 * MOCK_SCENARIO al arrancar. ?ui=<valor> solo cambia la interfaz (carga, error, etc.).
 */
export default async function Page({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const ui = parseUiState(params.ui);
  const { container } = await getRuntime();
  const view = applyUiState(await buildInboxView(container, null), ui);
  return <InboxMockPage initial={view} ui={ui} />;
}
