# Inconsistencias de documentación — Agency Core

## I-01: Stack de base de datos local vs Neon

**Documentos en conflicto:**
- `docs/01-arquitectura.md` §5: Neon Postgres + `@neondatabase/serverless` como driver.
- `docs/07-plan-maestro.md` §2.1: Docker solo desde E5; `mock` no requiere Docker.
- `docs/07-plan-maestro.md` E5: PGlite (Postgres en proceso, sin Docker, sin cuenta) como base local.

**Resolución (conservadora):** Usar PGlite para E5 (local sin red, sin cuenta). Mantener el adaptador Drizzle/Neon listo para E12 (despliegue final, sin ejecutar). El núcleo usa puertos; el adaptador de base es intercambiable.

## I-02: TypeScript versión (registro espejo vs realidad)

**Documentos en conflicto:**
- `npm view typescript version` devolvió `7.0.2` (versión no real del registro espejo del entorno).
- TypeScript 7.0.2 es incompatible con `typescript-eslint` 8.72.1 (requiere `typescript <6.1.0`).

**Resolución:** Usar TypeScript 5.9.3 (versión real estable, compatible con typescript-eslint). El catálogo de pnpm refleja 5.9.3. Se reportó en `docs/decisions/estado.md`.

## I-03: pnpm 12 vs esbuild bloqueo

**Documentos en conflicto:**
- `docs/07-plan-maestro.md` §2.1: pnpm como gestor del monorepo.
- pnpm 12.16.1 falla con `ERR_PNPM_IGNORED_BUILDS` en `esbuild@0.28.2` (dependencia de tsx/vite). No se encontró forma oficial de permitir el build en pnpm 12.

**Resolución:** Usar pnpm 9.15.9 (instalado en `/home/airhon/.local/bin`). Instala todo sin errores. `packageManager` en `package.json` raíz ajustado a `pnpm@9.15.9`.

## I-04: Better Auth en mock vs F0

**Documentos en conflicto:**
- `docs/05-plan-implementacion.md` F0.8: Better Auth con RBAC.
- `docs/07-plan-maestro.md` §2: cero dependencias externas hasta E12; `DATA_MODE=mock` por defecto.
- Corrección de rumbo (regla 2): Better Auth se incorpora en E12; en mock la sesión es un puerto con usuario fijo.

**Resolución:** Better Auth diferido a E12. Mock usa puerto de sesión con usuario fijo.

## I-05: `config` paquete propio vs integración en core

**Documentos en conflicto:**
- `docs/05-plan-implementacion.md` F0.4: `packages/config/env.ts` como paquete propio.
- Corrección de rumbo (regla 3, punto 4): `env.ts` puede ir en `core` o `contracts` si no justifica paquete propio.

**Resolución:** `env.ts` integrado en `@agency/core` (`packages/core/src/env.ts`). Se eliminó el paquete `config` vacío.
