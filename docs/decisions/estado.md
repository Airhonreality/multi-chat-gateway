# Estado del proyecto — Agency Core (modo local)

Última actualización: corrección de rumbo E1 (capas por capas).

## Capas completadas (en verde)

| Capa | Contenido | Comando que lo demuestra | Estado |
|------|-----------|--------------------------|--------|
| Raíz | package.json, pnpm-workspace.yaml con catálogo, tsconfig.base.json estricto, eslint.config.js, .env.example, .gitignore, scripts/setup-keys.ts | `pnpm install` (pnpm 9.15.9), `node_modules/.bin/tsc --noEmit` | ✅ Verde |
| `contracts` | Zod 4: InboundEventV1, OutboundMessageV1, RealtimeEventV1, ChannelCapabilities, esquemas IA/fuentes/CRM; suite de contrato común `test/channel-contract.ts`; 9 pruebas de esquemas | `tsc --noEmit -p packages/contracts/tsconfig.json`; `vitest run` (9 tests OK) | ✅ Verde |
| `core` | Puertos (`ports.ts`), dominio (`domain.ts` con máquinas de estado), casos de uso (`application.ts`), `env.ts` con validación Zod por entorno (falla si `DATA_MODE=mock && NODE_ENV=production`), 9 pruebas de dominio | `tsc --noEmit -p packages/core/tsconfig.json`; `vitest run` (9 tests OK) | ✅ Verde |
| Lint | ESLint 10 flat config con typescript-eslint, 0 errores en contracts + core | `eslint packages/contracts/src packages/contracts/test packages/core/src packages/core/test --ext .ts` | ✅ Verde (0 errores, 4 warnings) |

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

**Nota sobre TypeScript:** `npm view typescript version` devolvió `7.0.2` (versión no real / ficticia del registro espejo). TypeScript 7.0.2 es incompatible con `typescript-eslint` (requiere `<6.1.0`). Se usó `5.9.3` (versión real estable) en el catálogo. Se reporta como inconsistencia.

## Herramientas locales

- Node: v26.13.0 (no es LTS reconocida; se dejó como está. Si algún paquete nativo falla, se fijará `.nvmrc` y `engines`).
- pnpm: 9.15.9 instalado en `/home/airhon/.local/bin` (requiere `PATH`). pnpm 12.16.1 no se pudo usar (el binario reportaba versión inconsistente; `onlyBuiltDependencies` ya no es leído por pnpm 12). pnpm 9 instaló todo sin errores. Fecha de revisión: reintentar pnpm 12 cuando se añadan paquetes con scripts de build nativos (E5 PGlite, E3 Next.js).
- Git: repositorio local inicializado (sin remoto).

## Paquetes eliminados (alcance inmediato E1)

Eliminados por vacío / no usados todavía: `config`, `secrets`, `connectors`, `ai`, `db`, `ui`, `observability`.
- `secrets`: se implementará sin dependencias externas (node:crypto) cuando se necesite.
- `db` (PGlite + Drizzle): se crea en E5.
- `web` (Next.js + shadcn): se crea en E3.
- `config`: `env.ts` se integró en `@agency/core`.

## Inconsistencias registradas

Ver `docs/decisions/inconsistencias.md`.

## Pendiente

- E2: Modo mock completo (repos en memoria, canal simulado, realtime SSE, jobs en proceso, LLM guionado, fixtures, clock controlable, scenarios).
- E3: UI Next.js + shadcn (después de E2).
- E4-E12: según plan maestro.
- `pnpm install --frozen-lockfile` desde checkout limpio: verificar con pnpm 9.
