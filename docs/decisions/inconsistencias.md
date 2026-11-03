# Inconsistencias de documentación — Agency Core

## I-01: Stack de base de datos local vs Neon

**Documentos en conflicto:**
- `docs/01-arquitectura.md` §5: Neon Postgres + `@neondatabase/serverless` como driver.
- `docs/07-plan-maestro.md` §2.1: Docker solo desde E5; `mock` no requiere Docker.
- `docs/07-plan-maestro.md` E5: PGlite (Postgres en proceso, sin Docker, sin cuenta) como base local.

**Resolución (conservadora):** Usar PGlite para E5 (local sin red, sin cuenta). Mantener el adaptador Drizzle/Neon listo para E12 (despliegue final, sin ejecutar). El núcleo usa puertos; el adaptador de base es intercambiable.

## I-02: TypeScript versión (real 7.0.2 vs peer de typescript-eslint)

**Documentos en conflicto:**
- `npm view typescript version` devolvió `7.0.2` (versión real, publicada 2026-07-08).
- `typescript-eslint@8.72.1` declara como peer `typescript <6.1.0`, por lo que TS 7.0.2 no se puede usar con este linter.

**Resolución:** Usar TypeScript 5.9.3 (versión real estable compatible con typescript-eslint 8.72.1). El catálogo de pnpm refleja 5.9.3. Revisar cuando el peer de typescript-eslint se amplíe a TS ≥ 6.1.

## I-03: pnpm 12 vs ERR_PNPM_IGNORED_BUILDS (intentado, descartado)

**Documentos en conflicto:**
- `docs/07-plan-maestro.md` §2.1: pnpm como gestor del monorepo.
- pnpm 12.16.1 falla con `ERR_PNPM_IGNORED_BUILDS` en `esbuild@0.28.2` (dependencia de transitive de tsx/vite). Se probó `pnpm.onlyBuiltDependencies` en `package.json` raíz, pero pnpm 12 ya no lee ese campo ("no longer read"). Además, no se pudo instalar pnpm 12 correctamente en este entorno (el binario reportaba versión inconsistente).

**Resolución:** Usar pnpm 9.15.9 (en `/home/airhon/.local/bin`, requiere `PATH`). Instala todo sin errores; el build de esbuild es opcional (transitivo de tsx/vite) y no bloquea `tsc`, `vitest`, `eslint` ni `tsx`. Fecha de revisión: probar de nuevo pnpm 12 cuando se añadan paquetes con scripts de build nativos (por ejemplo, en E5 con PGlite o E3 con Next.js).

## I-04: eslint y typescript-eslint fuera del catálogo

**Política:** el catálogo de pnpm debe tener una sola versión de TypeScript, Zod, Vitest y tipos de Node.

**Resolución:** `eslint` (10.14.0) y `typescript-eslint` (8.72.1) están fijados directamente en `package.json` raíz, no en el catálogo. No hay otro paquete del workspace que los comparta, por lo que no hay desalignación. Se acepta como excepción documentada; si aparece un segundo consumidor, se mueven al catálogo.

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
