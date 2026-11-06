# E3 · Interfaz sobre mock: decisiones y límites

Estado: **pendiente de aprobación de E4**. Los contratos de UI (props de componentes y forma de los datos) pueden cambiar hasta que el equipo de usabilidad firme los flujos T1 a T7 y los estados de E3. Nada de esto está aprobado.

## Dependencias cambiadas (apps/web)

Versiones verificadas con `npm view`.

| Cambio | Versión | Motivo |
|--------|---------|--------|
| Quitar `storybook`, `@storybook/nextjs`, `@storybook/react`, `@storybook/addon-essentials`, `@storybook/addon-interactions`, `@storybook/addon-links` (8.6.0) | — | Con Next 16 fallaba el build: `Cannot find module 'next/config'`. |
| Añadir `storybook`, `@storybook/nextjs-vite`, `@storybook/addon-docs` | 10.6.6 | Framework Next + Vite compatible con Next 16. Coincide con la línea 10.x que documentaba `estado.md`. |
| `tailwindcss`, `@tailwindcss/postcss` 4.0.0 → 4.3.4 | 4.3.4 | Con 4.0.0 el escáner de Vite 8 fallaba (`Missing field negated on ScannerOptions.sources`). |

Nota: `pnpm-lock.yaml` de la raíz contiene estos cambios, pero también cambios de otras etapas que no pertenecen a E3. Debe commitearlo quien gestione la raíz.

## Configuración

- `apps/web/postcss.config.mjs` (nuevo): sin él Tailwind v4 no se aplicaba.
- `apps/web/src/app/globals.css`: bloque `@theme inline` que mapea las variables de shadcn (`--background`, `--primary`…) a utilidades `bg-*`/`text-*`. Sin él, `bg-background` era transparente.
- Scripts: `test` = `playwright test`; `storybook` = `storybook dev -p 6006`; `build-storybook`.

## Escenarios de mock

- `packages/mock` define la variable `MOCK_SCENARIO` (`scenarios.ts`). La página de la bandeja **todavía no consume `MockContainer`**: usa fixtures locales en `apps/web/src/app/inbox/inbox-mock-page.tsx`.
- Para que cada prueba use un escenario sin reiniciar el servidor, la página acepta `?escenario=<valor>`. El valor por defecto sale de `MOCK_SCENARIO` (`page.tsx` lo lee en el servidor).
- Escenarios de datos, con el mismo nombre que en `packages/mock`: `inbox-vacia`, `envio-fallido`, `envio-desconocido`, `conflicto-automode`, `ia-escribiendo` (este último no está en `packages/mock`).
- Escenarios solo de interfaz: `ui-cargando`, `ui-error`, `ui-desconectado`, `ui-volumen` (500 conversaciones).
- **TODO (E3→E5):** sustituir los fixtures por el contenedor de `packages/mock` y usar `parseMockScenario` de `@agency/mock`.

## Estados de E3 (cobertura)

| Estado | Dónde se ve | Storybook | Captura |
|--------|-------------|-----------|---------|
| Vacío | Lista y conversación | `Inbox/ThreeColumnInbox` · Vacio | 01 |
| Cargando | Lista (esqueleto) | `ThreeColumnInbox` · Cargando | 02 |
| Error | Lista, con Reintentar | `ThreeColumnInbox` · Error | 03 |
| Desconectado | Cabecera y lista | `ThreeColumnInbox` · Desconectado | 04 |
| Ventana cerrada | Composer deshabilitado | `Inbox/ConversationView` · VentanaCerrada | 05 |
| Envío en curso | Mensaje "Enviando" | `ConversationView` · EnvioEnCurso | 06 |
| Enviado | Mensaje "Enviado" | `ConversationView` · Enviado | 07 |
| Fallido | "Fallido" + Reintentar | `ConversationView` · Fallido | 08 |
| Desconocido | "Desconocido" + Comprobar estado | `ConversationView` · Desconocido | 09 |
| Borrador pendiente | Aprobar / Rechazar | `ConversationView` · BorradorPendiente | 10 |
| IA escribiendo | Indicador con paso actual | `ConversationView` · IAEscribiendo | 11 |
| Conflicto de automode | Aviso con Entendido | `ConversationView` · ConflictoAutomode | 12 |

Storybook compila (`pnpm --filter web build-storybook`). Las capturas se generan con `pnpm --filter web test` en `docs/ux-review/capturas/`.

## Atajos y paleta

- Ctrl/Cmd+K: paleta (cmdk) con conversaciones y acciones (cambiar modo, asignar). Escape cierra.
- Alt+↑ / Alt+↓: conversación anterior o siguiente.
- Ctrl/Cmd+Shift+A: cambiar modo automático de la conversación activa.

## Responsive

- Escritorio (≥1280 px): tres columnas.
- Tableta (768 a 1279 px): lista y conversación. El panel de contexto se oculta.
- Móvil: fuera de alcance inicial (la lista queda oculta por debajo de 768 px).

## Límites conocidos (no implementados en E3)

- T5: mover la etapa del cliente en el panel de contexto. El panel solo muestra la etapa.
- T6: crear cotización. Los textos existen en `strings.ts`, sin UI.
- Adjuntar archivos: muestra el aviso "no disponible", sin subida.
- Escritura optimista con confirmación al cambiar automode: el cambio es inmediato, sin confirmación ni registro de motivo.
- Datos de fixtures (contenido de mensajes, nombres de prueba) viven en `inbox-mock-page.tsx`, fuera de `strings.ts`. Son datos, no texto de interfaz.
- `packages/mock` no alimenta la UI todavía; la UI en modo `live` no existe.
- `apps/web/src/app/api/realtime/stream/route.ts` (E6): se quitó el parámetro `channel` de la firma (la ruta no tiene segmento dinámico, así que `params` era `undefined` y la función fallaba). El `ReadableStream` devuelve la función de limpieza desde `start()`, que Node ignora: el heartbeat no se limpia al cerrar. Pendiente para E6.
