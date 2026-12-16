import Link from "next/link";
import { strings } from "@/lib/strings";
import { AccionFormulario } from "./acciones";
import { activarFlujoAction, deshabilitarHerramientaAction, desactivarFlujoAction, habilitarHerramientaAction } from "./actions";
import type { DetalleAgente, FilaAgente, PanelFlujos, FilaFlujo } from "./service";
import type { FuenteConHerramientas } from "@agency/core";
import { estadoAgente, estadoFlujo, formatoVersion, nombresDeSecretos, rellenar } from "./view";

/*
 * Secciones de /agentes. Solo presentan datos ya leídos por service.ts. Las acciones van por
 * AccionFormulario y llegan a actions.ts, que vuelve a comprobar el permiso.
 */

const T = strings.agentesPage;
const SIN_DATO = T.noData;

const enlaceAgente = (slug: string) => `/agentes?seccion=agentes&agente=${encodeURIComponent(slug)}`;

export function PanelAgentes({ filas }: { filas: FilaAgente[] }) {
  return (
    <section aria-labelledby="h-agentes">
      <h2 id="h-agentes">{T.agentes.title}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{T.agentes.help}</p>
      {filas.length === 0 ? (
        <p className="mt-4">{T.agentes.empty}</p>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">{T.agentes.caption}</caption>
            <thead>
              <tr className="border-b">
                <th scope="col" className="py-2 pr-4">{T.agentes.colSlug}</th>
                <th scope="col" className="py-2 pr-4">{T.agentes.colName}</th>
                <th scope="col" className="py-2 pr-4">{T.agentes.colVersion}</th>
                <th scope="col" className="py-2 pr-4">{T.agentes.colModel}</th>
                <th scope="col" className="py-2 pr-4">{T.agentes.colConnection}</th>
                <th scope="col" className="py-2 pr-4">{T.agentes.colStatus}</th>
                <th scope="col" className="py-2">{T.agentes.colActions}</th>
              </tr>
            </thead>
            <tbody>
              {filas.map((fila, indice) => (
                <tr key={fila.slug ?? `sin-slug-${indice}`} className="border-b align-top">
                  <td className="py-2 pr-4 font-mono">{fila.slug ?? T.agentes.noSlug}</td>
                  <td className="py-2 pr-4">{fila.nombre}</td>
                  <td className="py-2 pr-4">{formatoVersion(fila.version)}</td>
                  <td className="py-2 pr-4">{fila.modelo ?? SIN_DATO}</td>
                  <td className="py-2 pr-4">{fila.conexion ?? SIN_DATO}</td>
                  <td className="py-2 pr-4">{estadoAgente(fila.version)}</td>
                  <td className="py-2">
                    {fila.slug ? (
                      <Link href={enlaceAgente(fila.slug)} className="underline">
                        {T.agentes.detail}
                        <span className="sr-only"> {fila.nombre}</span>
                      </Link>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function VistaDetalleAgente({ detalle }: { detalle: DetalleAgente }) {
  const titulo = rellenar(T.agentes.detailTitle, { name: detalle.nombre });
  return (
    <section aria-labelledby="h-detalle-agente">
      <p>
        <Link href="/agentes?seccion=agentes" className="underline">
          {T.agentes.back}
        </Link>
      </p>
      <h2 id="h-detalle-agente" className="mt-4">{titulo}</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {formatoVersion(detalle.version)} · {estadoAgente(detalle.version)} · {T.agentes.readOnly}
      </p>

      {detalle.config ? (
        <>
          <h3 className="mt-6 font-semibold">{rellenar(T.agentes.configCaption, { name: detalle.nombre })}</h3>
          <pre className="mt-2 max-h-96 overflow-auto rounded-md bg-muted p-3 text-xs" tabIndex={0}>
            {JSON.stringify(detalle.config, null, 2)}
          </pre>
        </>
      ) : null}

      <h3 className="mt-6 font-semibold">{T.agentes.history}</h3>
      {detalle.historial.length === 0 ? (
        <p className="mt-2">{T.agentes.noHistory}</p>
      ) : (
        <table className="mt-2 w-full text-left text-sm">
          <caption className="sr-only">{rellenar(T.agentes.historyCaption, { name: detalle.nombre })}</caption>
          <thead>
            <tr className="border-b">
              <th scope="col" className="py-2 pr-4">{T.agentes.colVersion}</th>
              <th scope="col" className="py-2">{T.agentes.colStatus}</th>
            </tr>
          </thead>
          <tbody>
            {detalle.historial.map((v) => (
              <tr key={v.version} className="border-b">
                <td className="py-2 pr-4">{formatoVersion(v.version)}</td>
                <td className="py-2">{v.actual ? T.agentes.historyCurrent : T.agentes.historyOld}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

export function PanelFlujos({ panel }: { panel: PanelFlujos }) {
  return (
    <section aria-labelledby="h-flujos">
      <h2 id="h-flujos">{T.flujos.title}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{T.flujos.help}</p>
      <p className="mt-3" data-testid="flujo-activo">
        {panel.activo ? rellenar(T.flujos.activeNow, { slug: panel.activo }) : T.flujos.noneActive}
      </p>
      {panel.filas.length === 0 ? (
        <p className="mt-4">{T.flujos.empty}</p>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">{T.flujos.caption}</caption>
            <thead>
              <tr className="border-b">
                <th scope="col" className="py-2 pr-4">{T.flujos.colSlug}</th>
                <th scope="col" className="py-2 pr-4">{T.flujos.colName}</th>
                <th scope="col" className="py-2 pr-4">{T.flujos.colVersion}</th>
                <th scope="col" className="py-2 pr-4">{T.flujos.colStatus}</th>
                <th scope="col" className="py-2">{T.flujos.colActions}</th>
              </tr>
            </thead>
            <tbody>
              {panel.filas.map((fila, indice) => (
                <FilaFlujoTabla key={fila.slug ?? `sin-slug-${indice}`} fila={fila} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function FilaFlujoTabla({ fila }: { fila: FilaFlujo }) {
  return (
    <tr className="border-b align-top">
      <td className="py-2 pr-4 font-mono">{fila.slug ?? SIN_DATO}</td>
      <td className="py-2 pr-4">{fila.nombre}</td>
      <td className="py-2 pr-4">{formatoVersion(fila.version)}</td>
      <td className="py-2 pr-4">{estadoFlujo(fila.activo)}</td>
      <td className="py-2">
        {fila.activo ? (
          <AccionFormulario accion={desactivarFlujoAction} etiqueta={T.flujos.deactivate} nombreAccesible={fila.nombre} />
        ) : fila.slug ? (
          <AccionFormulario accion={activarFlujoAction} campos={{ slug: fila.slug }} etiqueta={T.flujos.activate} nombreAccesible={fila.nombre} />
        ) : (
          <span className="text-muted-foreground">{T.flujos.notPublished}</span>
        )}
      </td>
    </tr>
  );
}

export function PanelHerramientas({ fuentes }: { fuentes: FuenteConHerramientas[] }) {
  return (
    <section aria-labelledby="h-herramientas">
      <h2 id="h-herramientas">{T.herramientas.title}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{T.herramientas.help}</p>
      {fuentes.length === 0 ? (
        <p className="mt-4">{T.herramientas.empty}</p>
      ) : (
        <div className="mt-4 space-y-8">
          {fuentes.map((fuente) => (
            <FuenteHerramientas key={fuente.source.id} fuente={fuente} />
          ))}
        </div>
      )}
    </section>
  );
}

function FuenteHerramientas({ fuente }: { fuente: FuenteConHerramientas }) {
  const { source, tools } = fuente;
  const nombresSecretos = nombresDeSecretos(source.secretRefs);
  const tipo = T.herramientas.types[source.kind];
  return (
    <div>
      <h3 className="font-semibold">{source.name}</h3>
      <p className="mt-1 text-sm">
        {T.herramientas.colType}: {tipo} · {T.herramientas.colActive}: {source.enabled ? T.herramientas.sourceActive : T.herramientas.sourceInactive}
      </p>
      <p className="mt-1 text-sm">
        {T.herramientas.colSecrets}: {nombresSecretos.length > 0 ? nombresSecretos.join(", ") : T.herramientas.noSecrets}
      </p>
      {tools.length === 0 ? (
        <p className="mt-2 text-sm">{T.herramientas.noTools}</p>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">{rellenar(T.herramientas.tableCaption, { name: source.name })}</caption>
            <thead>
              <tr className="border-b">
                <th scope="col" className="py-2 pr-4">{T.herramientas.colTool}</th>
                <th scope="col" className="py-2 pr-4">{T.herramientas.colReadOnly}</th>
                <th scope="col" className="py-2 pr-4">{T.herramientas.colEnabled}</th>
                <th scope="col" className="py-2">{T.herramientas.colToolAction}</th>
              </tr>
            </thead>
            <tbody>
              {tools.map((herramienta) => {
                const motivoId = `motivo-${source.name}-${herramienta.toolId}`.replace(/[^a-zA-Z0-9_-]/g, "-");
                const soloLectura = herramienta.readOnly;
                const campos = { fuente: source.name, herramienta: herramienta.toolId };
                return (
                  <tr key={herramienta.id} className="border-b align-top">
                    <td className="py-2 pr-4 font-mono">{herramienta.toolId}</td>
                    <td className="py-2 pr-4">{soloLectura ? T.herramientas.yes : T.herramientas.no}</td>
                    <td className="py-2 pr-4">{herramienta.enabled ? T.herramientas.yes : T.herramientas.no}</td>
                    <td className="py-2">
                      <AccionFormulario
                        accion={herramienta.enabled ? deshabilitarHerramientaAction : habilitarHerramientaAction}
                        campos={campos}
                        etiqueta={herramienta.enabled ? T.herramientas.disable : T.herramientas.enable}
                        deshabilitado={!soloLectura && !herramienta.enabled}
                        describidoPor={!soloLectura ? motivoId : undefined}
                      />
                      {!soloLectura ? (
                        <p id={motivoId} className="mt-1 text-sm text-muted-foreground">
                          {T.herramientas.writeReason}
                        </p>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
