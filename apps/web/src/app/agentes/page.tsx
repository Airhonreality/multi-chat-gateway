import type { ReactNode } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { adminGate } from "@/lib/secrets/admin";
import { Shell } from "@/app/ajustes/shell";
import { Alert } from "@/components/ui/alert";
import { strings } from "@/lib/strings";
import { depsDeGate } from "./deps";
import { PanelAgentes, PanelFlujos, PanelHerramientas, VistaDetalleAgente } from "./panels";
import { detalleAgente, listarAgentes, listarFlujos, listarFuentes, type AgentesDeps } from "./service";

/*
 * /agentes: vista de agentes publicados, flujos (activar o desactivar) y herramientas (habilitar
 * las de solo lectura). Solo `admin:manage`. La configuración se cambia con `pnpm agentes`.
 * Las pestañas son enlaces `?seccion=`, así funcionan también sin JavaScript.
 */
export const dynamic = "force-dynamic";

const T = strings.agentesPage;
const SECCIONES = ["agentes", "flujos", "herramientas"] as const;
type Seccion = (typeof SECCIONES)[number];

type Params = Record<string, string | string[] | undefined>;

function seccionDe(valor: string | string[] | undefined): Seccion {
  return typeof valor === "string" && (SECCIONES as readonly string[]).includes(valor) ? (valor as Seccion) : "agentes";
}

export default async function AgentesPage({ searchParams }: { searchParams: Promise<Params> }) {
  const gate = await adminGate();
  if (gate.kind === "anonymous") redirect("/acceso?next=/agentes");
  if (gate.kind === "forbidden") {
    return (
      <Shell current="agentes">
        <Alert variant="destructive">{T.noPermission}</Alert>
      </Shell>
    );
  }
  if (gate.kind === "unavailable") {
    return (
      <Shell current="agentes">
        <Alert variant="destructive">{gate.reason}</Alert>
      </Shell>
    );
  }

  const params = await searchParams;
  const seccion = seccionDe(params.seccion);
  const agente = typeof params.agente === "string" ? params.agente : undefined;
  const deps: AgentesDeps = depsDeGate(gate);

  let contenido: ReactNode;
  try {
    contenido = await contenidoDe(seccion, agente, deps);
  } catch {
    // El error original puede traer datos de la base: no se muestra.
    contenido = <Alert variant="destructive">{T.loadError}</Alert>;
  }

  return (
    <Shell current="agentes">
      <p className="mb-4 text-sm text-muted-foreground">{T.cliNote}</p>
      <nav aria-label={T.sectionsLabel} className="mb-6 flex flex-wrap gap-4 border-b pb-2">
        {SECCIONES.map((s) => (
          <Link
            key={s}
            href={`/agentes?seccion=${s}`}
            aria-current={seccion === s ? "page" : undefined}
            className="text-sm font-medium text-muted-foreground aria-[current=page]:text-primary aria-[current=page]:underline"
          >
            {T.tabs[s]}
          </Link>
        ))}
      </nav>
      {contenido}
    </Shell>
  );
}

async function contenidoDe(seccion: Seccion, agente: string | undefined, deps: AgentesDeps): Promise<ReactNode> {
  if (seccion === "flujos") {
    return <PanelFlujos panel={await listarFlujos(deps)} />;
  }
  if (seccion === "herramientas") {
    return <PanelHerramientas fuentes={await listarFuentes(deps)} />;
  }
  if (agente !== undefined) {
    const detalle = await detalleAgente(deps, agente);
    if (!detalle) return <Alert variant="destructive">{T.agentes.notFound}</Alert>;
    return <VistaDetalleAgente detalle={detalle} />;
  }
  return <PanelAgentes filas={await listarAgentes(deps)} />;
}
