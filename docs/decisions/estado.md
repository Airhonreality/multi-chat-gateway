# Estado del proyecto — Agency Core (modo local)

Última actualización: E1 y E2 completadas (corrección de rumbo aplicada).

## Capas completadas (en verde)

| Capa | Contenido | Comando que lo demuestra | Estado |
|------|-----------|--------------------------|--------|
| Raíz | package.json, pnpm-workspace.yaml con catálogo, tsconfig.base.json estricto, eslint.config.js, .env.example, .gitignore, scripts/setup-keys.ts, turbo.json | `pnpm install` (pnpm 9.15.9), `pnpm typecheck`, `pnpm test`, `pnpm lint` | ✅ Verde |
| `contracts` | Zod 4: InboundEventV1, OutboundMessageV1, RealtimeEventV1, ChannelCapabilities, esquemas IA/fuentes/CRM; suite de contrato común `test/channel-contract.ts`; 9 pruebas de esquemas | `pnpm --filter @agency/contracts typecheck` y `test` | ✅ Verde |
| `core` | Puertos (`ports.ts`), dominio (`domain.ts` con máquinas de estado), casos de uso (`application.ts`), `env.ts` con validación Zod por entorno (falla si `DATA_MODE=mock && NODE_ENV=production`), 9 pruebas de dominio | `pnpm --filter @agency/core typecheck` y `test` | ✅ Verde |
| `mock` | Repositorios en memoria, canal simulado, realtime en proceso, jobs en proceso, LLM guionado, fuentes con fixtures, secretos AES-256-GCM (dev), reloj controlable, contenedor con Fixtures (2 orgs, 25 contactos, 100 productos, proyectos, etapas, canales), 27 pruebas | `pnpm --filter @agency/mock typecheck` y `test` | ✅ Verde |
| `web` | Placeholder para E3 (tsconfig, placeholder.ts, scripts no-op) | `pnpm --filter web typecheck` | ✅ Verde |
| Lint (workspace) | ESLint 10 flat config con typescript-eslint, 0 errores | `pnpm lint` | ✅ Verde (0 errores, warnings de `any` solo en mock) |

## Verificación en clon limpio

`git clone . /tmp/test && pnpm install --frozen-lockfile && pnpm typecheck && pnpm test` → **todo verde** (4 paquetes typecheck, 6 tareas test). El lockfile es consistente.

## Dependencias añadidas (versiones verificadas con `npm view`)

| Paquete | Versión | Motivo |
|---------|---------|--------|
| typescript | 5.9.3 (catálogo) | Compilación estricta |
| zod | 4.6.7 (catálogo) | Esquemas de contrato |
| vitest | 5.1.0 (catálogo) | Pruebas unitarias |
| @types/node | 26.6.6 (catálogo) | Tipos de Node |
| eslint | 10.14.0 | Lint |
| typescript-eslint | 8.72.1 | Lint para TypeScript |
| turbo | 2.11.10 | Orquestación del monorepo |
| tsx | 4.23.15 | Ejecución de scripts TS |
| neverthrow | 8.2.0 | Tipo Result en core |

**Nota sobre TypeScript:** `npm view typescript version` devolvió `7.0.2` (versión real, publicada 2026-07-08), pero `typescript-eslint@8.72.1` declara peer `typescript <6.1.0`. Se usó `5.9.3` en el catálogo. Revisar cuando el peer se amplíe.

## Herramientas locales

- Node: v26.13.0 (no es LTS reconocida; se dejó como está).
- pnpm: 9.15.9 instalado en `/home/airhon/.local/bin` (requiere `PATH`). pnpm 12.16.1 no se pudo usar correctamente en este entorno. Fecha de revisión: reintentar pnpm 12 en E3/E5.
- Git: repositorio local inicializado (sin remoto, sin push). Últimos commits: `ddfceb3` (E1), `d39dd7e` (correcciones docs), `343d305` (E2).

## Paquetes eliminados (alcance inmediato E1/E2)

Eliminados por vacío / no usados todavía: `config`, `connectors`, `ai`, `db`, `ui`, `observability`.
- `secrets`: implementado dentro de `@agency/mock` (AES-256-GCM con node:crypto, sin dependencias externas).
- `db` (PGlite + Drizzle): se crea en E5.
- `web` (Next.js + shadcn): placeholder creado, se instala en E3.
- `config`: `env.ts` se integró en `@agency/core`.

## Inconsistencias registradas

Ver `docs/decisions/inconsistencias.md`.

## Pendiente

- E3: UI Next.js + shadcn/ui (después de E2; no instalar Next.js hasta cerrar E2).
- E4: Gate de usabilidad (docs/ux-review/).
- E5: Base de datos local (PGlite + Drizzle).
- E6: Jobs y realtime locales (Inngest dev).
- E7: Canal cloud-api simulado.
- E9: Motor de IA.
- E10/E11: Fuentes de datos y CRM.
- E12: Preparación del despliegue.
