# E2: escenarios del modo mock y ubicación de la suite de contrato

Estado: aceptada (E2). Ámbito: `packages/mock`, `packages/contracts/test`.

## 1. Activación de escenarios

- Variable de entorno `MOCK_SCENARIO` (o opción `scenario` de `MockContainer`, que tiene prioridad).
- Valores válidos: `MOCK_SCENARIOS` en `packages/mock/src/scenarios.ts` (tipo `MockScenario`).
- Sin variable o vacía: camino feliz.
- Valor desconocido: `MockContainer` lanza `[mock] escenario desconocido "..." ... Valores válidos: ...`.
- `packages/core/src/env.ts` no valida `MOCK_SCENARIO`. Su única responsabilidad es el arranque (`DATA_MODE`, `NODE_ENV`). Se mantuvo sin cambios para no tocar core.

## 2. Efecto de cada escenario

| Escenario | Efecto en el adaptador | Prueba |
|---|---|---|
| `inbox-vacia` | `seedFixtures()` no siembra conversaciones | `escenarios.test.ts` |
| `cliente-enojado` | `SimulatedLLM` con guion `cliente-enojado` (analizador hostil, requiere humano) | idem |
| `envio-fallido` | cola determinista del canal: transitorio, luego permanente, luego ok | idem |
| `envio-desconocido` | tasa de `unknown` = 1; `statusOf(clientRef)` devuelve `unknown` | idem |
| `ventana-cerrada` | reloj +25 h; el canal rechaza texto con `WINDOW_CLOSED` si el último inbound supera 24 h (medido con el `Clock`) | idem |
| `conflicto-automode` | conversación con versión 3 y ejecución de IA con `expectedVersion` 2; `findAutomodeConflicts()` la detecta | idem |
| `datos-desactualizados` | `SimulatedDataSource` con `sourceUpdatedAt` de hace 90 días; `isStaleSource` lo verifica | idem |
| `llm-lento` | retardo de 2000 ms en `SimulatedLLM` | idem (fake timers) |
| `llm-error` | `SimulatedLLM` devuelve `LLM_ERROR` | idem |

Las salidas del LLM se validan con `safeParse` contra el esquema que pasa el llamador (`AnalyzerOutput`, `GeneratorOutput`, `JudgeOutput` de `@agency/contracts`). Una salida inválida devuelve `LLM_SCHEMA`.

El envío `unknown` devuelve `ok: true` con `providerMessageId: null`, porque `ChannelPort` no tiene variante `unknown`. La reconciliación se hace por `clientRef`, no por id de proveedor.

## 3. Suite de contrato: dónde vive

Decisión: la suite se queda en `packages/contracts/test/channel-contract.ts` y la importan los tests de `packages/mock`. Ninguna dependencia apunta a mock desde contracts.

- Motivo: la regla de capas de `.dependency-cruiser.cjs` prohíbe que contracts importe de `packages/*` distinto de sí mismo. Mock ya depende de contracts. Invertir la dependencia la rompería.
- `packages/mock/test/channel-contract.test.ts` ejecuta la suite contra el canal por defecto y contra los canales de los escenarios `envio-fallido`, `envio-desconocido` y `ventana-cerrada`.
- Cambio de forma en la suite: los resultados de `send` y `fetchStatus` usan `value`, igual que `ChannelPort` en `packages/core/src/ports.ts`. Antes usaban `receipt` y `status`, que no coincidían con el puerto real.
- Cuando existan adaptadores reales (cloud-api, instagram, baileys), cada uno importará la misma suite desde su propio paquete de tests.

## 4. Fixtures

- 25 contactos (15 de carpintería, 10 de fundación) con UUID válidos. Antes, los contactos 11-25, el catálogo, las etapas y los proyectos usaban identificadores no hexadecimales que fallaban `z.string().uuid()`.
- 100 productos con `priceMinor` en céntimos (bigint) y unidades `pieza`, `m2`, `ml`, `kit`, `hora`.
- 3 proyectos y 4 etapas de pipeline.
- 6 conversaciones de la organización de carpintería, con último inbound a 2-12 h del instante base.

## 5. Límites conocidos

- `packages/core/src/application.ts` solo contiene tipos. No hay casos de uso implementados, así que el mock no puede demostrar recibir, responder ni aprobar de extremo a extremo. Eso requiere implementar casos de uso en core, fuera del alcance de E2 según el encargo.
- `apps/web` no consume `MockContainer` (usa fixtures locales). La prueba de arranque cubre `loadEnv` y el contenedor, no el proceso de la aplicación.
- `tsconfig` de mock solo incluye `src/`; los tests no se comprueban con `tsc`. Vitest sí los ejecuta.
