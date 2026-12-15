import type { AgentesAdminDeps } from "@agency/core";
import type { Db } from "../src/connection";
import { AgentRepository, FlowRepository, ToolSourceRepository } from "../src/agents-repo";

/*
 * Prueba de tipos (no la ejecuta Vitest): comprueba en compilación que las implementaciones de
 * db satisfacen los puertos de core. Se verifica con `pnpm typecheck` (tsconfig de test/).
 */
/*
 * Desajuste conocido (ver informe de la rama): core declara `slug: string` en AgenteRegistro y
 * FlujoRegistro, pero db devuelve `null` cuando la entidad no tiene versión publicada. Core no se
 * modifica aquí. Cuando core acepte `string | null`, estas directivas dejarán de tener error y
 * tsc lo señalará: quitarlas entonces.
 */
export function construirDepsAgentes(db: Db): AgentesAdminDeps {
  return {
    // @ts-expect-error slug: core exige string; db devuelve string | null (ver comentario de arriba)
    agents: new AgentRepository(db),
    // @ts-expect-error slug: core exige string; db devuelve string | null (ver comentario de arriba)
    flows: new FlowRepository(db),
    tools: new ToolSourceRepository(db),
  };
}
