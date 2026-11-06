# E9: motor de IA con LLM simulado

Estado: aceptada (puerta de E9 con LLM simulado). Ámbito: `packages/core/src/ai`, `packages/core/test/ai*`, `packages/mock/src/llm.ts`, `packages/mock/test/llm*`, `packages/llm-provider`.

## 1. Pipeline

`runAiPipeline` (`packages/core/src/ai/pipeline.ts`) ejecuta las etapas de doc 04, sección 2:

| Etapa | Archivo | Qué hace |
|---|---|---|
| context | `context.ts` | Conversación, ventana de historial acotada por tokens, contacto, proyecto, presupuesto del día. Las notas internas se cargan solo para el validador. |
| guardas | `guards.ts` | Inyección y pedidos de datos internos se detectan sin llamar al modelo. Los pedidos de datos internos escalan sin gastar tokens. |
| analyzer | `analyzer.ts` | Salida `AnalyzerOutput` (Zod). Si `requiresHuman` o sentimiento hostil, escala. |
| generator | `generator.ts` | Bucle de herramientas, máximo 6 pasos. Cada paso es `tool_call` o `final`. `final` cumple el papel de `draft_reply`. |
| validator | `validator.ts`, `grounding.ts` | Capa determinista obligatoria; después juez opcional. |
| policy | `policy.ts` | `escalate`, `draft` (`draft_only` o `approval_required`) o `auto_send`. |
| dispatch | `dispatch.ts` | Envío con `dispatchMessage` (CAS sobre la versión leída), borrador o escalado con `setAutomode`. |

Las etapas son funciones con puertos inyectados. No hay estado global ni lectura de variables de entorno.

## 2. Decisiones

- **Sin puerto nuevo para el modelo.** El generador usa `LLMPort.generateStructured` con un esquema de paso (`GeneratorStep`). Así el contrato del mock y del adaptador real no cambia.
- **Grounding por unidades menores.** Montos en céntimos; `1.200`, `1200`, `1,200` y `1.200,50` se normalizan antes de comparar. La moneda se compara cuando el texto la indica. Un número sin unidad ni moneda no se valida.
- **Bloqueo, luego una reescritura.** Cualquier hallazgo `block` pide una reescritura con realimentación. Si el segundo intento también bloquea, escala. El juez no puede aprobar lo que la capa determinista bloquea.
- **Fallo del juez = borrador.** Si el juez no responde, la respuesta queda como borrador con `JUDGE_UNAVAILABLE`. Nunca se envía sin validación completa.
- **Alcance del servidor.** Las herramientas reciben la organización y el proyecto del contexto. Un `organizationId` en los argumentos del modelo se ignora (prueba en `ai-adversarial.test.ts`).
- **Presupuesto.** Al alcanzar el límite diario (`budgetState`), la política fuerza `draft_only`. El coste se registra tras cada llamada, incluidas las que vencen.
- **Tiempos.** Plazo por llamada (5 s) y plazo total (20 s). Un resultado tardío se descarta; si vence el plazo total, no se despacha nada (`state.aborted`).
- **Escalado.** `setAutomode(HUMAN, reason = 'escalation')`. Un conflicto de versión no revierte el escalado.
- **Acciones.** `request_quote`, `set_stage` y `create_note` requieren aprobación por defecto. El borrador completo espera al humano. `handoff` escala. Ninguna acción se ejecuta todavía (ver sección 5).
- **Registro.** Una fila de `ai_runs` por ejecución, con hallazgos y herramientas en `output`. No hay fila por etapa.

## 3. Herramientas

`catalog_search`, `catalog_get`, `quote_preview` (determinista, no crea cotización), `docs_search` y `project_status`. Los datos vienen de `CatalogRepository`, `ProjectRepository` y `DocumentSearchPort`. Ninguna escribe.

`quote_preview` no aplica impuestos ni descuentos: el impuesto es 0 hasta las reglas de precios de E10. Por eso cualquier descuento o IVA que el modelo mencione queda sin respaldo y se bloquea.

## 4. Pruebas

| Tipo | Archivo | Pruebas |
|---|---|---|
| Grounding (tabla) | `packages/core/test/ai-grounding.test.ts` | 50 |
| Presupuesto | `packages/core/test/ai-budget.test.ts` | 12 |
| Pipeline (escalado, reescritura, tiempos, conflicto, juez) | `packages/core/test/ai-pipeline.test.ts` | 29 |
| Herramientas | `packages/core/test/ai-tools.test.ts` | 16 |
| Adversarias | `packages/core/test/ai-adversarial.test.ts` | 19 |
| Evals (3 personas, 2 casos cada una, umbral `minPassRate = 1`) | `packages/core/test/ai-evals/` | 3 |
| Escenarios del mock con el contenedor | `packages/mock/test/llm-pipeline.test.ts` | 12 |
| Simulador del mock | `packages/mock/test/llm-scenarios.test.ts` | 12 |
| Adaptador del proveedor (fetch simulado) | `packages/llm-provider/test/` | 26 |

Escenarios del mock de IA que pasan con LLM simulado: `ninguno` (envío con precio grounded), `cliente-enojado` (escala), `llm-error` (error reintentable, sin envío), `llm-lento` (dentro del plazo se envía; por encima del plazo se corta), `conflicto-automode` (borrador por `version_conflict`), `ventana-cerrada` (borrador), `datos-desactualizados` (cifra de 90 días bloqueada), `inbox-vacia` (omitido), presupuesto agotado (borrador), `envio-fallido` y `envio-desconocido` (el relay los deja en `failed` o `unknown`, sin reintento).

## 5. Lo no verificado y lo pendiente

- **Proveedor real.** `packages/llm-provider` implementa `LLMPort` sobre la API de Messages con `fetch` inyectado. No se ha ejecutado ninguna llamada real. No se han verificado los nombres de modelo (`claude-haiku-5-5`, `claude-sonnet-5-5`), la forma exacta de la respuesta ni los precios de `model_pricing`.
- **Evals con modelo real.** Las evals usan un LLM de guion; miden la lógica del pipeline, no la calidad del modelo. Los umbrales por persona de doc 04 quedan para la fase con proveedor real.
- **Langfuse.** No integrado. Las trazas se guardan solo en `ai_runs`.
- **Inngest.** La función `ai-pipeline` está cableada: ejecuta `runAiRequest` (core) con el LLM simulado en mock, idempotente por id de evento. El límite de concurrencia por conversación (1) queda a cargo de Inngest.
- **Persistencia.** Presupuesto, `validation_findings`, `prompt_versions` y `conversation_summaries` no tienen tabla ni repositorio. El presupuesto usa `AiBudgetPort` (en memoria en el mock).
- **Ejecución de acciones.** `set_stage` (E11) y la cotización desde `request_quote` quedan pendientes; hoy solo generan borrador.
- **Eventos `ai.step`** en realtime: no emitidos.
- **Códigos añadidos al diseño:** `GROUNDING_STALE`, `DISCOUNT_NOT_AUTHORIZED`, `GROUNDING_PRODUCT`, `JUDGE_TONE`, `JUDGE_FLAG` y `JUDGE_UNAVAILABLE`. Se documentan en `validator.ts` y `grounding.ts`.
- **Datos sin fecha.** Una fuente sin `sourceUpdatedAt` se trata como de antigüedad infinita: sus cifras se bloquean.
