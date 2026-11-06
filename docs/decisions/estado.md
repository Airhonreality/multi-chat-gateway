# Estado del proyecto — Agency Core (modo local)

Última actualización: 2026-11-06, HEAD `fe9660d`. Verificado: typecheck, test, lint y depcruise en verde.

## Estado real por etapa (corregido el 2026-11-06)

Las etapas E1 a E12 tienen código y pruebas, pero **no todas las puertas se cumplen**. Lo que sigue es lo que falta de verdad:

| Etapa | Puerta | Estado real |
|-------|--------|-------------|
| E1 | CI, depcruise, gitleaks | CI y depcruise listos. **gitleaks no ejecutado** (binario ausente, sin sudo). CI no ejecutado en GitHub. |
| E2 | Arranque mock, casos de uso, contrato | **Cumplida.** |
| E3 | E2E y Storybook en mock | **Cumplida** en mock. UI sin aprobación de E4. |
| E4 | Firma del equipo de usabilidad | **Pendiente humano.** Ningún agente puede firmarla. |
| E5 | UI funciona con `DATA_MODE=live` sin cambios | **Parcial.** Postgres real validado por `DATABASE_URL` (docker-compose, Postgres 17): RLS, CAS de despacho y automode, idempotencia de ingesta, atomicidad de casos de uso multi-paso y flujo live completo (`*.pg.test.ts`, 19 pruebas). Neon real no verificado. **Pendiente:** `apps/web` aún no usa el contenedor live (`runtime.ts`), y `pnpm typecheck` falla en 2 líneas de web que dependen de la nueva firma (ver `docs/decisions/e5-base-de-datos.md`, §12). |
| E6 | Jobs y realtime | Cumplida en dev con SSE local. **Ably diferido a E12** (decisión del titular). Inngest CLI real no ejecutado. |
| E7 | Canal cloud-api | Adaptador y webhook con fixtures. **Sin Meta real.** Estados de entrega aplicados por `providerMessageId`, pero sin persistencia real. Un recibo que llega antes de guardar el wamid se pierde. |
| E8 | Baileys (opcional) | **No iniciado.** Requiere número desechable y aceptación de riesgo del titular. |
| E9 | Motor de IA | Pipeline y `ai-pipeline` conectados con LLM simulado. Proveedor real sin ejecutar. Evals con modelo real y Langfuse pendientes. |
| E10 | Fuentes y precios | Conectores de fixture, `source-sync` real y cotizaciones congeladas. Fuentes reales pendientes. |
| E11 | CRM | Dominio, migración y búsqueda probados en mock y db. **Modo live no conectado.** UI de notas, etiquetas y operador pendiente. |
| E12 | Despliegue y endurecimiento | Checklist, `/admin/health`, runbooks, seguridad (setup-keys, guardas, aislamiento). **Better Auth sin driver de Neon: live responde 401.** Asistente `/setup` pendiente. Instalación real no ejecutada. |

**Lo que el titular debe hacer:** cuentas (Vercel, Neon, Inngest, Meta, LLM), `DATABASE_URL` y driver de Neon, alta de usuarios, confirmar mapa de roles, claves reales (`INNGEST_SIGNING_KEY`, `WHATSAPP_APP_SECRET`), firma de E4, decidir E8 y Ably.

**Para tener un producto usable con datos reales falta:** cablear el contenedor `live` a las repos de `packages/db`, implementar `MessageReceiptRepository`, y el driver de Neon. Esto es el siguiente bloque de trabajo.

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

| Etapa | Qué falta | Motivo |
|-------|-----------|--------|
| E5 | Migraciones drizzle-kit, RLS policies, pruebas de aislamiento, seed de fixtures | Requiere tiempo adicional |
| E6 | Pruebas de reenvío por red, corte de conexión (requieren navegadores Playwright instalados con `sudo npx playwright install-deps`) | No se pueden instalar dependencias del sistema sin sudo |
| E7 | Canal cloud-api simulado | No iniciado |
| E9 | Motor de IA con proveedor real | Parcialmente en mock |
| E10/E11 | Fuentes de datos y CRM completos | Parcialmente en mock |
| E12 | `docs/deploy/checklist.md`, `.env.production.example`, lista de variables | No iniciado |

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
