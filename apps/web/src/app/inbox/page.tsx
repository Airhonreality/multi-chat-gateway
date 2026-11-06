import { InboxMockPage } from "./inbox-mock-page";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * Bandeja en modo mock. El escenario llega en la URL (?escenario=<valor>) o, si falta,
 * de la variable de entorno MOCK_SCENARIO (nombre de packages/mock). Se resuelve en el
 * servidor para que el primer render ya sea el del escenario pedido.
 */
export default async function Page({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const requested = typeof params.escenario === "string" ? params.escenario : (process.env.MOCK_SCENARIO ?? "");
  return <InboxMockPage scenario={requested} />;
}
