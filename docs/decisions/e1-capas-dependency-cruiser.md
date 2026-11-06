# E1 · Reglas de capas (dependency-cruiser), excepciones y gitleaks

Fecha: 2026-11-05. Responsable de la puerta de E1: pendiente de firma del titular.

Fuente de las reglas: `docs/01-arquitectura.md`, sección 2 (tabla de capas), aplicada a la estructura real de `packages/core/src` (archivos planos `domain.ts`, `application.ts`, `ports.ts`, `env.ts`, no subcarpetas).

Configuración: `.dependency-cruiser.cjs` (raíz). Ejecución: `pnpm depcruise`. Versión fijada: `dependency-cruiser@18.7.2` (consultada con `npm view dependency-cruiser version`; engines `^22||^24||>=26`).

## Reglas activas

| Regla | Qué prohíbe |
|---|---|
| `no-ciclos` | Ciclos en `packages/` |
| `web-no-ciclos` | Ciclos en `apps/web` (salvo E1-03) |
| `no-modulos-sin-resolver` | Imports que no resuelven |
| `contracts-solo-depende-de-zod` | `packages/contracts/src` importa de otros paquetes o apps |
| `contracts-solo-zod-externo` | `packages/contracts/src` importa de npm distinto de zod |
| `core-no-importa-adaptadores` | `packages/core` importa de mock, db, channel-*, realtime-*, jobs-*, ai, connectors, secrets, observability, ui o apps |
| `core-no-sdks-de-infraestructura` | `packages/core` importa drizzle, pglite, neon, pg, inngest, ably, next, react |
| `dominio-no-importa-aplicacion` | `domain.ts` importa `application.ts` |
| `dominio-solo-contracts-zod-y-result` | `domain.ts` importa de otros módulos distintos de contracts y del tipo de `ports.ts` (E1-01, E1-04) |
| `puertos-no-importan-aplicacion` | `ports.ts` importa `application.ts` |
| `mock-y-db-no-importan-web` | `packages/mock` o `packages/db` importan de `apps/web` |
| `paquetes-no-importan-apps` | Cualquier paquete importa de una app |
| `apps-no-importan-otra-app` | Una app distinta de web importa de `apps/web` |
| `web-no-drivers-de-base-de-datos` | `apps/web` importa drizzle, pglite, neon o pg |
| `web-no-sdk-de-proveedor` | `apps/web` importa inngest o ably (salvo E1-02) |

La resolución de `@/*` y de `@agency/*` usa `apps/web/tsconfig.json`. Así, un import de `@agency/mock` desde `packages/core` se resuelve al código fuente aunque core no declare esa dependencia, y la regla lo detecta.

### Verificación de la regla

- Archivo temporal `packages/core/src/zz-e1-violacion-temporal.ts` con `import { MockContainer } from "@agency/mock"`: `pnpm depcruise` falla con `core-no-importa-adaptadores` (rc distinto de 0). El archivo se borró después y `pnpm depcruise` vuelve a pasar.
- Archivo temporal `apps/web/src/zz-e1-sdk-temporal.ts` con `import ... from "inngest"`: falla con `web-no-sdk-de-proveedor`. Se borró.

## Excepciones (código existente que incumple una regla)

Ninguna excepción está hecha para ocultar un error nuevo: cada una se limita a archivos concretos.

**E1-01 · `domain.ts` importa tipos de `@agency/contracts`.** La tabla de §2 dice que el dominio solo puede importar zod. El dominio usa tipos de contratos. Se permite contracts en la regla. Revisar en E2: si los tipos son de dominio, moverlos a `domain.ts` y quitar la excepción.

**E1-02 · Inngest en `apps/web`.** `apps/web/src/app/api/inngest/route.ts` y `apps/web/src/lib/inngest/functions.ts` importan `inngest` directamente. La tabla de presentación no permite SDK de proveedor. Excepción en la regla `web-no-sdk-de-proveedor` (`pathNot`). Plan: mover a `packages/jobs-inngest` (adaptador `JobPort`) en E6. Fecha de revisión: al cerrar E6.

**E1-03 · Ciclos de solo tipos en la UI de la bandeja.** En `apps/web/src/components/inbox/`, `three-column-inbox.tsx`, `conversation-view.tsx`, `conversation-list.tsx`, `context-panel.tsx` y `command-palette.tsx` se importan tipos entre sí (`import type`). No generan ciclo en ejecución, pero dependency-cruiser los cuenta. Se excluyen de `web-no-ciclos`. Plan: mover los tipos (`MessageItem`, `ConversationItem`, `ContactContext`, `Automode`) a un archivo propio en E3. Fecha de revisión: al cerrar E3.

**E1-04 · `domain.ts` importa el tipo `Result` de `ports.ts`.** Es import de tipo. Se permite en la regla de dominio. Plan: mover `Result` a un módulo de tipos compartido (o al dominio) antes de que el dominio crezca. Fecha de revisión: E2.

## gitleaks

**Estado: no instalado en este entorno. La prueba de detección NO se ha ejecutado.** `command -v gitleaks` no devuelve nada, y no hay sudo. No se instaló nada sin permiso.

Configuración preparada: `.gitleaks.toml` (reglas por defecto más allowlist mínima: `.env.example` y `packages/mock/src/fixtures.ts`).

Cómo instalar sin sudo (la última release publicada es v8.30.1, consultada con `gh api repos/gitleaks/gitleaks/releases/latest`):

```bash
# Opción 1: binario de la release, en ~/.local/bin (sin sudo)
cd /tmp && curl -sSLO https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz
tar -xzf gitleaks_8.30.1_linux_x64.tar.gz gitleaks && mv gitleaks /home/airhon/.local/bin/
gitleaks version

# Opción 2: si hay Go instalado
go install github.com/zricethezav/gitleaks/v8@latest   # verificar el módulo vigente antes
```

Prueba de detección (fuera del repo, pendiente de ejecutar):

```bash
mkdir -p /tmp/gl-test && cd /tmp/gl-test && git init -q
printf 'TOKEN=AKIA%s\n' "$(head -c 32 /dev/urandom | base32 | tr -dc 'A-Z0-9' | head -c 16)" > leak.txt   # cadena con forma de clave AWS, generada al vuelo, no real
git add leak.txt && git -c user.email=t@t -c user.name=t commit -qm test
gitleaks git --config /home/airhon/Proyectos/multi_chat_gateway/.gitleaks.toml --redact -v   # debe reportar fuga
```

Pendiente de verificar en la primera ejecución real: que la regla de AWS dispara con el valor de prueba y que no hay falsos positivos en el repositorio completo (`gitleaks git --config .gitleaks.toml`).

## CI (`.github/workflows/ci.yml`)

Jobs: `install`, `typecheck`, `lint`, `test`, `depcruise`, `gitleaks`. Usan `pnpm` 9.15.9, `node-version-file: .nvmrc` y `pnpm install --frozen-lockfile`. Acciones fijadas a las releases consultadas en la API de GitHub: `actions/checkout@v7.0.1`, `actions/setup-node@v7.1.0`, `pnpm/action-setup@v6.1.1`, `gitleaks/gitleaks-action@v3.0.0`.

**No ejecutado en GitHub Actions.** No hay remoto en el repositorio. Validado solo sintácticamente con `yaml` (parseo sin errores y estructura de jobs revisada). La puerta de E1 exige CI verde en un pull request de prueba: pendiente.

## Node y engines

- `.nvmrc`: `26.13.0` (salida de `node -v`, sin la `v`). Node 26.13.0 aparece como LTS (`lts: "Lithium"`) en `nodejs.org/dist/index.json`, así que no requiere justificación de no-LTS.
- `engines.node` de la raíz: cambiado de `>=20` a `>=22`, porque `dependency-cruiser@18.7.2` no declara soporte para Node 20.

## Riesgos abiertos

- El depcruise de la raíz depende del estado de `apps/web` en el momento de ejecutarlo. Al escribir este documento había imports sin resolver en `apps/web` (`@storybook/react` y `@storybook/nextjs`, y `./command-palette` que luego apareció). Son errores de esa app, no de la configuración.
- La puerta de E1 pide firma del responsable (sección 5 del plan maestro): pendiente.
