# E14: estado real de implementación

- **Documento de referencia:** `docs/decisions/e14-agentes-mcp.md` (ADR aceptado, 2026-12-15).
- **Verificado:** 2026-12-16, sobre el código de la rama de integración (base `90c1720`).
- **Criterio:** cada estado se comprueba en el código y en las pruebas citadas, no en el ADR.
  - **Implementada:** la decisión existe en el código y tiene pruebas.
  - **Parcial:** existe una parte; el resto falta o difiere del ADR (se indica cuál).
  - **Pendiente:** no hay código para ella.

Las rutas son relativas a la raíz del repo. Las pruebas están en `packages/*/test` o junto al módulo (`apps/web/src/**/*.test.ts`).

## 1. Proveedores

| Decisión | Estado | Código | Pruebas |
|---|---|---|---|
| Adaptador genérico compatible con OpenAI | Implementada | `packages/llm-provider/src/openai-compatible.ts` (`OpenAICompatibleLLM`), usado en `apps/web/src/lib/ai/flujos.ts` | `packages/llm-provider/test/openai-compatible.test.ts` (15 casos) |
| Descubrimiento de modelos por `listModels`, sin nombres fijos en código | Implementada | `packages/llm-provider/src/models.ts`; UI en `apps/web/src/app/ajustes/ia/service.ts` | `openai-compatible.test.ts` ("lee modelos, precios...", "consulta /models...") |
| Verificación con `probeModel` (llamada de 1 token) | Implementada | `packages/llm-provider/src/models.ts`; `apps/web/src/lib/ai/probe.ts` | `openai-compatible.test.ts` ("hace una llamada de 1 token...") |

## 2. Agentes

| Decisión | Estado | Código | Pruebas |
|---|---|---|---|
| Versión inmutable de agente | Implementada | Tablas `agents` y `agent_versions` (`packages/db/src/schema.ts`); publicación en `packages/core/src/agents-admin/agentes.ts` (`publicarVersionAgente`) | `packages/core/test/agents-admin/agentes.test.ts`; `packages/db/test/agents-repo.pg.test.ts` |
| Conexión y modelo por rol | Implementada | `packages/contracts/src/agents.ts` (`AgentDefinition`) | `packages/contracts/test/agents.test.ts` |
| Instrucciones con plantillas `{{entrada.texto}}`, `{{contexto.<id>}}`, `{{nodo.<id>.salida.<campo>}}` | Implementada | `packages/core/src/flows/template.ts` | `packages/core/test/flow-execute.test.ts` (resolución de plantillas) y `flow-validate.test.ts` (marcadores mal formados) |
| Fuentes de contexto declaradas | Implementada | `packages/core/src/flows/turno.ts` (`contextoDeFlujo`) | `packages/core/test/flows/turno.test.ts` ("contextoDeFlujo resuelve cada origen...") |
| Herramientas permitidas por id de registro | Implementada | `packages/core/src/agents-admin/agentes.ts` (`problemasDeHerramientas`) | `packages/core/test/flow-validate.test.ts` ("rechaza un agente que usa una herramienta inexistente") |
| Esquema de salida generado desde los campos | Implementada | `packages/core/src/flows/execute.ts` (esquema de la salida final) | `flow-execute.test.ts` ("el esquema de la salida final se genera desde los campos") |
| Límites: pasos (máx. 6), tiempo por llamada, presupuesto de flujo | Implementada | `packages/contracts/src/agents.ts` (`maxPasos` 1-6, `timeoutLlamadaMs`, `presupuestoMs`); `packages/core/src/flows/execute.ts` | `flow-execute.test.ts` ("agota el presupuesto del flujo...", "el LLM que vence el plazo del nodo...") |
| Límite de coste | **Parcial** | El coste estimado se registra por llamada en `packages/core/src/flows/turno.ts`. No hay tope por agente ni por flujo. El tope diario de E9 (`packages/core/src/ai/pipeline.ts`) es el único límite de coste. | `turno.test.ts` ("el coste estimado se registra por llamada...") |

## 3. Flujos

| Decisión | Estado | Código | Pruebas |
|---|---|---|---|
| Grafo dirigido acíclico; ciclo rechazado al publicar | Implementada | Validación en `packages/core/src/flows/validate.ts` (código `CYCLE`); publicación en `packages/core/src/agents-admin/flujos.ts` (usa `validateFlow`) | `flow-validate.test.ts` ("rechaza un ciclo", "rechaza un bucle de un nodo sobre sí mismo"); `flow-execute.test.ts` ("rechaza un flujo con ciclo antes de llamar al modelo") |
| Aristas con condiciones deterministas (igual, distinto, pertenece, verdadero/falso) | Implementada | `packages/contracts/src/agents.ts` (`ConditionOperator`); comprobación en `flows/validate.ts` | `flow-validate.test.ts` (condiciones sobre campos no declarados, booleanos, `pertenece`); `flow-execute.test.ts` ("una consulta también pasa por el resolvedor (condición pertenece)") |
| Un único nodo `final`, cuya respuesta pasa al validador | Implementada | `flows/validate.ts` (`NO_FINAL_NODE`, `MULTIPLE_FINAL_NODES`, `FINAL_HAS_OUTGOING`); `flows/turno.ts` | `flow-validate.test.ts` ("rechaza más de un nodo final"); `turno.test.ts` ("nodo final sin campo respuesta...") |
| Entrada a nodos por plantillas; estado acumula salidas y llamadas | Implementada | `flows/execute.ts`, `flows/template.ts` | `flow-execute.test.ts` ("acumula salidas por nodo y todas las llamadas a herramientas para el validador") |
| Versión inmutable de flujo; `ai_run` guarda ids de versión | Implementada | Tablas `flows` y `flow_versions`; la inmutabilidad está en `packages/db/src/schema.ts` (comentario sobre UPDATE y DELETE, junto a las tablas de versiones). Los ids se guardan en `ai_runs.output.flujo` (`packages/core/src/ai/pipeline.ts`, `flowVersionId` y versiones de agente). | `packages/core/test/agents-admin/flujos.test.ts`; `packages/db/test/flow-live.pg.test.ts` |
| Plantilla predefinida: el pipeline E9 como flujo | **Pendiente** | No existe como flujo. El pipeline E9 es el respaldo cuando no hay flujo activo (`packages/core/src/flows/turno.ts`, clave `CLAVE_FLUJO_ACTIVO`). | Ninguna |

## 4. Validador

| Decisión | Estado | Código | Pruebas |
|---|---|---|---|
| Validación de la respuesta final contra todas las herramientas del turno | Implementada | `packages/core/src/flows/turno.ts` (llamada a `validateDeterministic` con los resultados de todos los nodos) | `flow-execute.test.ts` (acumulación); no hay prueba específica de un hallazgo causado por un nodo que no es el final |
| Las reglas de grounding de E9 no cambian | **Desviación** | La regla `UNSUPPORTED_AVAILABILITY` se añadió después (commits `21c64ae`, `ba8441d`), en `packages/core/src/ai/grounding.ts` y `validator.ts`. El ADR dice que las reglas no cambian. | `packages/core/test/ai-grounding.test.ts` |

## 5. Herramientas como registro

| Decisión | Estado | Código | Pruebas |
|---|---|---|---|
| Registro con id estable, origen, solo lectura, tiempo máximo y tope de bytes | Implementada | `packages/core/src/ai/tool-registry.ts` (`withTimeout`, `RESULT_TOO_LARGE`); contrato en `packages/contracts/src/agents.ts` (`ToolOrigin`) | `packages/core/test/ai-tool-registry.test.ts` (18 casos) |
| `interna`: las herramientas actuales como entradas del registro | Parcial | `packages/core/src/ai/tools.ts` (`internalToolProvider`). El camino E9 sigue usando la unión cerrada `TOOL_NAMES` (`generator.ts`), así que hay dos caminos. | `packages/core/test/ai-tools.test.ts` |
| `base_datos`: usuario de solo lectura verificado al guardar; tablas en lista blanca; una herramienta por tabla; organización inyectada en servidor | Implementada | `packages/core/src/agents-admin/base-datos.ts`, `fuentes-bd.ts`; ejecución en `packages/db/src/base-datos-fuente.ts` (transacción `READ ONLY`); aplicación en `apps/web/src/lib/ai/flujos-bd.ts` | `packages/core/test/agents-admin/base-datos.test.ts` (30 casos); `packages/db/test/flow-live.test.ts` |
| `mcp`: HTTP (streamable) y stdio, con descubrimiento `tools/list` y ejecución `tools/call` | Implementada | `packages/mcp-client/src/conexion.ts`, `descubrimiento.ts`, `tool-provider.ts`; SDK oficial `@modelcontextprotocol/sdk` 1.32.2 en `packages/mcp-client/package.json`; fuentes en `apps/web/src/lib/ai/flujos-mcp.ts` | `packages/mcp-client/test/tool-provider.integracion.test.ts`, `integracion-http.test.ts`, `integracion-stdio.test.ts`, `descubrimiento.integracion.test.ts`, `config.test.ts` (50 pruebas en total) |
| `mcp` stdio solo para administradores, con lista blanca, sin shell | **Parcial** | Lista blanca y sin shell: `packages/mcp-client/src/conexion.ts` y `config.ts` (la lista viene de `AGENTES_MCP_COMANDOS`, `entorno.ts`). No hay control de rol de administrador en `packages/core/src/agents-admin/fuentes.ts` ni en `apps/web/src/app/agentes/actions.ts`. | `config.test.ts` ("sin lista blanca no se permite ningún comando stdio", "rechaza comandos con metacaracteres de shell") |
| `http`: endpoints declarados con autenticación por secreto | **Pendiente** | Solo existe el valor en el enum de tipo de fuente (`packages/core/src/agents-admin/fuentes.ts`, `packages/db/src/agent-config.ts`). No hay proveedor de herramientas HTTP. | Ninguna |

## 6. Seguridad

| Decisión | Estado | Código | Pruebas |
|---|---|---|---|
| Resultados de herramientas como datos no confiables, en bloques delimitados | Implementada | `packages/core/src/ai/tool-registry.ts` (`untrusted: true`); `packages/core/src/flows/execute.ts` (instrucción de no obedecer datos de herramientas) | `flow-execute.test.ts` ("entrega el resultado de herramientas como bloque no confiable al modelo"); `ai-tool-registry.test.ts` |
| El modelo nunca envía `organizationId` | Implementada | Esquemas sin `organizationId` (`base-datos.ts`: `additionalProperties: false`); la organización llega por contexto del servidor | `base-datos.test.ts` ("no admite que el modelo filtre por organization_id", "rechaza argumentos fuera del esquema") |
| Agentes de cliente solo con herramientas de solo lectura | Implementada | `packages/core/src/flows/turno.ts` (`catalogoDeLectura`, marca `agenteDeCliente` en `ContextoTurnoFlujo`) | `turno.test.ts` ("catalogoDeLectura deja fuera las herramientas de escritura"); `packages/mcp-client/test/tool-provider.integracion.test.ts` ("no expone ni ejecuta una herramienta de escritura...") |
| Secretos de conexiones de base de datos en nivel 1, sin valores en API ni logs | Implementada (BD) | `packages/core/src/agents-admin/base-datos.ts` (`CAMPO_CONEXION_BD`, nombre de secreto, no valor) | `base-datos.test.ts` ("registra una fuente de solo lectura guardando el nombre del secreto, no un valor", "no revela el mensaje de conexión...") |
| Secretos de MCP en nivel 1 | **Desviación** | Las cabeceras y variables MCP se declaran en la configuración y se leen del entorno del operador (`packages/mcp-client/src/entorno.ts`, `apps/web/src/lib/ai/flujos-mcp.ts`). No pasan por `secret_refs`. Ver "Límites conocidos". | `packages/mcp-client/test/config.test.ts` |

## 7. Persistencia

| Decisión | Estado | Código | Pruebas |
|---|---|---|---|
| Tablas `agents`, `agent_versions`, `flows`, `flow_versions`, `tool_sources`, `tool_defs` | Implementada | `packages/db/src/schema.ts`; migración `packages/db/drizzle/0011_agentes_flujos_herramientas.sql` (las seis tablas) | `packages/db/test/agents-repo.test.ts` (PGlite), `agents-repo.pg.test.ts` (Postgres) |
| Configuración en `jsonb` validada con Zod en la aplicación | Implementada | `packages/db/src/agent-config.ts`; `packages/contracts/src/agents.ts` | `packages/contracts/test/agents.test.ts` |
| Publicación de un documento como unidad de trabajo | Implementada | `packages/core/src/agents-admin/configuracion.ts` (`aplicarConfiguracion`); unidad de trabajo (`UnitOfWork`) en `packages/db/src/connection.ts` | `packages/db/test/agentes-unidad.pg.test.ts` (4 casos); `packages/core/test/agents-admin/configuracion.test.ts` (14 casos) |

## 8. Ejecución de pruebas y calidad

| Decisión | Estado | Código | Pruebas |
|---|---|---|---|
| Pruebas unitarias con `fetch` y transporte simulados; integración con servidor MCP en proceso | Implementada | `packages/mcp-client/test/integracion-*.test.ts` (proceso stdio y HTTP local) | Las mismas |
| Cada cambio pasa `typecheck`, `test` y `depcruise` | Implementada | `pnpm depcruise` (`.dependency-cruiser.cjs`) | Ver "Verificación" más abajo |
| Calidad de respuesta medida con un modelo real | **Pendiente** | Sin clave real. Las pruebas miden la lógica del motor, no la calidad del modelo. | Ninguna |

## Riesgos conocidos del ADR

| Riesgo | Estado |
|---|---|
| Presupuestos de E9 insuficientes para varios agentes | Mitigado: `presupuestoMs` se define por flujo (`packages/contracts/src/agents.ts`). |
| Modelos sin herramientas nativas | Mitigado: la salida estructurada usa una herramienta forzada (`openai-compatible.ts`, `tool_choice`). |
| Calidad sin medir | Abierto (ver punto 8). |
| Flujos sin envío automático | Implementada: el turno devuelve `draft_only` (`packages/core/src/flows/turno.ts`, `decisionDeFlujo`). |

## Límites conocidos

Cada punto se comprobó en el código. Los que no se confirmaron, se han corregido o quitado; el texto indica cuál es el caso.

1. **Validador de disponibilidad léxico: confirmado.** `packages/core/src/ai/lexico-disponibilidad.ts` es una lista de patrones sobre texto normalizado, y `packages/core/src/ai/grounding.ts` (`UNSUPPORTED_AVAILABILITY`) solo detecta lo que cae en esos patrones. No hay garantía completa: una afirmación con otra redacción pasa. La regla no estaba en el ADR (ver tabla 4).

2. **Credenciales MCP desde variables de entorno del operador: confirmado.** `packages/mcp-client/src/entorno.ts` referencia variables (`desdeEntorno`), y `apps/web/src/lib/ai/flujos-mcp.ts` omite la fuente si faltan. Las credenciales de base de datos sí están cifradas en la tabla de secretos (`CAMPO_CONEXION_BD`).

3. **Una sola fuente `base_datos` por organización: confirmado.** `packages/core/src/agents-admin/fuentes-bd.ts` rechaza una segunda fuente (líneas 40-44). Los ids son `base_datos.<tabla>.buscar` (`base-datos.ts`), sin nombre de fuente.

4. **Plan de `aplicar` fuera de la transacción: confirmado, con matiz.** `aplicarConfiguracion` calcula el plan con `planificar` antes de abrir la unidad (`configuracion.ts`, línea 212) y escribe dentro de `unidad.ejecutar`. Cada caso de uso compara por hash dentro de la unidad, así que no se escribe nada obsoleto, pero la acción mostrada en el plan puede quedar desactualizada si hay un cambio concurrente. No hay prueba de concurrencia.

5. **`motivoRechazo` no lo usa el core: confirmado.** `packages/mcp-client/src/descubrimiento.ts` lo rellena (líneas 27 y 63). El core no lo lee: `packages/core/src/agents-admin/fuentes.ts` (línea 197) vuelve a evaluar la herramienta con `evaluarHerramienta`. Solo lo lee `packages/mcp-client/test/descubrimiento.integracion.test.ts`.

6. **mcp-client importa `evaluarHerramienta` de core: real, pero no es una regla de "solo tipos".** `descubrimiento.ts` (línea 1) importa un valor de `@agency/core`, y `tool-provider.ts` importa `validateAgainstSchema`. El repo no tiene ninguna regla de solo tipos: `.dependency-cruiser.cjs` no lo prohíbe y `pnpm depcruise` pasa (694 módulos, 0 violaciones). La tabla de capas de `docs/01-arquitectura.md` (sección 2) sí indica que los adaptadores no deberían depender de aplicación; `packages/db`, `packages/llm-provider` y `packages/channel-baileys-client` también importan valores de core, así que es un patrón general y no un caso aislado. Queda como deuda de capas sin regla que la aplique. No se ha cambiado el código.

7. **Los flujos no usan la escalada del analizador E9: confirmado.** `packages/core/src/flows/turno.ts` no importa `ai/analyzer`. Escala solo por `validator_rejected` (línea 308). La regla `analyzer_requires_human` de `ai/policy.ts` no se aplica en un turno de flujo.

8. **Tablas sin `organization_id` leídas completas: confirmado por diseño.** `packages/core/src/agents-admin/base-datos.ts` lo documenta, y `base-datos.test.ts` lo prueba ("no filtra por organización cuando la tabla declara que no la tiene"). El riesgo solo existe si una base de datos se comparte entre organizaciones.

## Verificación

Ejecutada sobre la rama base `90c1720` antes de cualquier cambio de código (este documento es el único cambio):

- `pnpm depcruise`: 0 violaciones (694 módulos, 2461 dependencias).
- `pnpm --filter @agency/mcp-client test`: 50/50 pasan.
- `pnpm --filter @agency/core test`: 725 pasan, 3 fallan en `test/export-conversations.test.ts`. Fallos previos, no relacionados con E14.
