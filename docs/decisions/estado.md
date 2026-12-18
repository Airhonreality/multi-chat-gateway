# Estado del proyecto — Agency Core (modo local)

Última actualización: 2026-11-06 (tras la entrega E5/E7/E12 de web en live). Verificado: typecheck, test, lint y depcruise en verde; pruebas Postgres con `DATABASE_URL` (ver e6 §12).

## Estado real por etapa (corregido el 2026-11-06)

Las etapas E1 a E12 tienen código y pruebas, pero **no todas las puertas se cumplen**. Lo que sigue es lo que falta de verdad:

| Etapa | Puerta | Estado real |
|-------|--------|-------------|
| E1 | CI, depcruise, gitleaks | CI y depcruise listos. **gitleaks no ejecutado** (binario ausente, sin sudo). CI no ejecutado en GitHub. |
| E2 | Arranque mock, casos de uso, contrato | **Cumplida.** |
| E3 | E2E y Storybook en mock | **Cumplida** en mock. UI sin aprobación de E4. |
| E4 | Firma del equipo de usabilidad | **Pendiente humano.** Ningún agente puede firmarla. |
| E5 | UI funciona con `DATA_MODE=live` sin cambios | **Parcial, avanzada.** Postgres real por `DATABASE_URL` (docker-compose, Postgres 17): RLS, CAS de despacho, idempotencia, atomicidad, contratos de repositorio y carrera de recibos (`*.pg.test.ts`). Listados de bandeja (`listByOrganization`, `listByConversation`), recibos pendientes y migraciones bundle-safe resueltos (`docs/decisions/e5-base-de-datos.md`, §13). `apps/web` en live usa `createLiveContainer`; probados en Postgres local el sign-in, la lectura de sesión, la guarda de `/inbox` y la carga de la bandeja. **No probado en live:** envío desde la UI, aprobación de borradores y CRM. Neon real no verificado. |
| E6 | Jobs y realtime | Cumplida en dev con SSE local. **Ably diferido a E12** (decisión del titular). Inngest CLI real no ejecutado. |
| E7 | Canal cloud-api | Adaptador y webhook con fixtures. **Sin Meta real.** Estados de entrega aplicados por `providerMessageId` con persistencia Postgres real. Un recibo que llega antes de guardar el wamid queda en `pending_receipts` y el relay lo aplica al guardar el id (`docs/decisions/e5-base-de-datos.md`, §13; prueba en `apps/web/tests/e2e/webhook-live-pg.spec.ts`). Pendiente: limpieza de recibos de wamids que nunca se guardan. |
| E8 | Baileys (opcional) | **No iniciado.** Requiere número desechable y aceptación de riesgo del titular. |
| E9 | Motor de IA | Pipeline y `ai-pipeline` conectados con LLM simulado. Proveedor real sin ejecutar. Evals con modelo real y Langfuse pendientes. |
| E10 | Fuentes y precios | Conectores de fixture, `source-sync` real y cotizaciones congeladas. Fuentes reales pendientes. |
| E11 | CRM | Dominio, migración y búsqueda probados en mock y db. **Modo live no conectado.** UI de notas, etiquetas y operador pendiente. |
| E12 | Despliegue y endurecimiento | Checklist, `/admin/health`, runbooks, seguridad (setup-keys, guardas, aislamiento). **Better Auth en live funciona sobre Postgres local** (`DATABASE_URL`): sign-in, sesión y guarda de `/inbox` probados (`auth-live-session.spec.ts`). **Neon sin verificar.** Asistente `/setup` parcial. Instalación real no ejecutada. |

**Lo que el titular debe hacer:** cuentas (Vercel, Neon, Inngest, Meta, LLM), `DATABASE_URL` de Neon, alta de usuarios, confirmar mapa de roles, claves reales (`INNGEST_SIGNING_KEY`, `WHATSAPP_APP_SECRET`), firma de E4, decidir E8 y Ably.

**Para live con datos reales falta:** verificar contra Neon, probar en live el envío desde la UI, la aprobación de borradores y el CRM, y limpiar `pending_receipts` de wamids huérfanos.

## Capas completadas (en verde)

| Capa | Contenido | Comando que lo demuestra | Estado |
|------|-----------|--------------------------|--------|
| Raíz | package.json, pnpm-workspace.yaml con catálogo, tsconfig.base.json estricto, eslint.config.js, .env.example, .gitignore, scripts/setup-keys.ts, turbo.json | `pnpm install`, `pnpm typecheck`, `pnpm test`, `pnpm lint` | ✅ Verde |
| `contracts` | Zod 4: InboundEventV1, OutboundMessageV1, RealtimeEventV1, ChannelCapabilities, esquemas IA/fuentes/CRM; suite de contrato común | `pnpm --filter @agency/contracts typecheck` y `test` (9 tests) | ✅ Verde |
| `core` | Puertos, dominio (máquinas de estado), casos de uso, `env.ts` (falla si `DATA_MODE=mock && NODE_ENV=production`) | `pnpm --filter @agency/core typecheck` y `test` (9 tests) | ✅ Verde |
| `mock` | Repos en memoria, canal simulado, realtime, jobs, LLM guionado, fuentes, secretos AES-256-GCM, clock, contenedor, fixtures (2 orgs, 25 contactos, 100 productos) | `pnpm --filter @agency/mock typecheck` y `test` (27 tests) | ✅ Verde |
| `web` | Next.js 16.4.4, React 19.3.1, Tailwind v4, shadcn/ui componentes, bandeja 3 columnas, strings ES, placeholder | `pnpm --filter web typecheck` | ✅ Verde |
| `db` | PGlite@0.5.14, drizzle-orm@0.45.4, esquema Drizzle completo (30+ tablas), repositorios Drizzle | `pnpm --filter @agency/db typecheck` y `test` (1 test) | ✅ Verde |
| Lint workspace | ESLint flat config, 0 errores en todos los paquetes | `pnpm lint` | ✅ Verde |

## Verificación en clon limpio

`git clone . /tmp/test && pnpm install --frozen-lockfile && pnpm typecheck && pnpm test` → **todo verde** (6 paquetes typecheck, 7 tareas test, 51 pruebas totales).

## Dependencias añadidas (versiones verificadas con `npm view`)

| Paquete | Versión | Motivo |
|---------|---------|--------|
| typescript | 5.9.3 | Compilación estricta (TS 7.0.2 incompatible con typescript-eslint peer <6.1) |
| zod | 4.6.7 | Esquemas de contrato |
| vitest | 5.1.0 | Pruebas unitarias |
| @types/node | 26.6.6 | Tipos de Node |
| eslint | 10.14.0 | Lint |
| typescript-eslint | 8.72.1 | Lint para TypeScript |
| turbo | 2.11.10 | Orquestación monorepo |
| tsx | 4.23.15 | Ejecución scripts TS |
| neverthrow | 8.2.0 | Tipo Result en core |
| @electric-sql/pglite | 0.5.14 | Postgres en proceso para E5 |
| drizzle-orm | 0.45.4 | ORM para E5 |
| drizzle-kit | 0.31.11 | Migraciones para E5 |
| inngest | 4.26.2 | Jobs durables para E6 |
| next | 16.4.4 | Framework web para E3 |
| react | 19.3.1 | UI para E3 |
| storybook | 10.6.5 | Catálogo de estados para E3 |
| playwright | 1.64.1 | Pruebas E2E para E3 |
| dependency-cruiser | 18.7.2 | Reglas de capas en CI (E1, ver `e1-capas-dependency-cruiser.md`) |

## E1 · Fundaciones (estado)

- CI en `.github/workflows/ci.yml` (install, typecheck, lint, test, depcruise, gitleaks). Validado solo como YAML; **no ejecutado en GitHub** (sin remoto).
- Reglas de capas: `.dependency-cruiser.cjs`, con excepciones E1-01 a E1-04 documentadas.
- gitleaks: **no instalado** en este entorno; configuración lista en `.gitleaks.toml`; instrucciones en `e1-capas-dependency-cruiser.md`.
- `.nvmrc`: 26.13.0 (LTS). `engines.node`: `>=22`.

## Herramientas locales

- Node: v26.13.0
- pnpm: 9.15.9 en `/home/airhon/.local/bin` (requiere `PATH`). pnpm 12 no usable en este entorno.
- Git: repositorio local (sin remoto, sin push). Últimos commits: `ddfceb3` (E1), `d39dd7e` (docs), `343d305` (E2), `4b49fe0` (E3), `2d692ad` (E4), `dc8f4f3` (E5 parte 1), `e76155b` (E5 parte 2), `d9d71b4` (E6 parte 1), `2723c0c` (E5/E6 pruebas).

## Paquetes del workspace

`@agency/contracts`, `@agency/core`, `@agency/mock`, `@agency/db`, `web`

## Inconsistencias registradas

Ver `docs/decisions/inconsistencias.md` (I-01 a I-05).

## Pendiente

Esta sección reemplaza el estado anterior (que estaba desfasado). Lo vigente es la tabla de arriba.

| Etapa | Qué falta | Motivo |
|-------|-----------|--------|
| E1 | gitleaks ejecutado; CI corrido en GitHub | Binario ausente y sin sudo; el repo se publicó después |
| E4 | Firma del equipo de usabilidad | Decisión humana, no delegable |
| E5 | Verificar contra Neon; limpieza de `pending_receipts` huérfanos | Requiere cuenta de Neon |
| E6 | Inngest CLI real; Ably validado con cuenta real (`REALTIME_MODE=ably` aún no recibe eventos en el stream) | Requiere cuenta de Ably y de Inngest |
| E7 | Meta real (número de prueba, App Secret, webhook público) | Requiere cuenta de Meta |
| E8 | Experimento Baileys (opcional) | Requiere número desechable y aceptación de riesgo del titular |
| E9 | Proveedor de LLM real, evals con modelo y Langfuse | Requiere clave de proveedor |
| E10/E11 | Fuentes reales; CRM en modo live (notas, etiquetas, operador en UI) | Pendiente de implementación y de cuentas |
| E12 | Instalación real en Vercel y Neon; asistente `/setup` completo | Requiere cuentas del titular |

**Cambios de dependencias relevantes:** `ably@2.30.0` en `packages/realtime-ably`. Lockfile corregido para `workspace:*` de `@agency/realtime-ably`.

## Fuente de verdad del QR de WhatsApp

El QR lo decide el gateway en vivo (`GET /api/gateway/qr`, `apps/web/src/app/canales/qr-vivo.ts`); si no responde, vale el último evento `gateway.qr` de la base con su hora, solo dentro de 2 minutos y con el gateway vivo. El registro en memoria del proceso web no decide el QR.

## Comandos para el titular

```bash
export PATH=/home/airhon/.local/bin:$PATH
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm lint
pnpm --filter web dev    # Levanta la bandeja en modo mock
```

## Qué el titular debe hacer

1. Aprobación de UX por el equipo de usabilidad (E4 - docs/ux-review/)
2. Despliegue final con cuentas (E12 - docs/deploy/checklist.md)
3. Instalar navegadores Playwright: `sudo npx playwright install-deps`
4. Ejecutar pruebas E2E: `pnpm --filter web test`
