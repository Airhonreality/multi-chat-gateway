# E12: instalación de instancia y endurecimiento (paso sin cuentas)

Estado: en curso. Este documento registra lo que se puede hacer sin cuentas del titular, lo que queda pendiente y el resultado de la verificación. **E12 no está cerrado:** su puerta exige una instalación real por una persona ajena al desarrollo (`docs/07-plan-maestro.md`, E12), y eso requiere cuentas y valores del titular.

Ámbito: `docs/deploy/`, `docs/runbooks/`, `.env.production.example`, `scripts/load/`, `apps/web/src/app/admin/`, `apps/web/src/app/api/realtime/simulate-inbound/`, `apps/web/tests/e2e/admin-*.spec.ts`, `packages/core/test/env-production-example.test.ts`, y los cambios de cierre en `packages/mock` (solo lectura para `/admin/health` y texto del escenario).

## 1. Entregables de este paso

| Punto | Entregable | Estado |
|---|---|---|
| 1 | `docs/deploy/checklist.md` | Hecho. Sin ejecutar contra servicios |
| 2 | `.env.production.example` y prueba contra `env.ts` | Hecho. 7 pruebas en `packages/core/test/env-production-example.test.ts` |
| 3 | `/admin/health` (modo de datos, base, outbox, realtime, presupuesto) | Hecho. Prueba E2E en `admin-health.spec.ts` |
| 4 | Runbooks: mensajes dead, presupuesto de IA, firma del webhook, corte de realtime | Hecho. Ninguno ejecutado en ejercicio |
| 5 | Scripts k6 en `scripts/load/` y `docs/runbooks/caos.md` | Hecho. k6 no instalado; sintaxis validada con `node --check` |
| 6a | `simulate-inbound` responde 404 salvo `DATA_MODE=mock` y `NODE_ENV!=production` | Hecho. Matriz en `admin-simulate-gate.spec.ts`; 404 por HTTP comprobado en modo live |
| 6b | Contrato de `envio-fallido` en E2 y E6 | Hecho. Texto de `SCENARIO_DESCRIPTIONS` corregido; sin cambio de comportamiento |
| 6c | Ably como decisión pendiente | Hecho. `e6-jobs-realtime.md` §9 |
| 7 | Revisión de seguridad básica | Hecho. Hallazgos en la sección 2 |

## 2. Revisión de seguridad

Búsqueda sobre archivos versionados (`git grep`), no sobre `node_modules`.

| Id | Severidad | Hallazgo | Estado |
|---|---|---|---|
| S-1 | Alta | `scripts/setup-keys.ts` genera valores **fijos** (`ENCRYPTION_MASTER_KEY` derivada de una cadena literal, `AUTH_SECRET` y `SETUP_TOKEN` constantes). `docs/06` sugiere usarlo para generar claves. Una instancia que lo use tendría una clave maestra predecible. | Abierto. El checklist prohíbe usarlo en producción y da el comando con `openssl`. Corregir el script es cambio de código fuera del ámbito de este paso |
| S-2 | Crítica en live | **Ninguna ruta de `apps/web` autentica.** `GET /api/inbox` devuelve la vista completa de la organización de demo. Las rutas de mutación actúan con `DEMO_ORG_ID` y `DEMO_MEMBERSHIP_ID` fijos. Las comprobaciones de organización de los repositorios existen, pero no hay sesión ni membresía. | Diferido a E12 (Better Auth, `inconsistencias.md` I-04). **No implementado.** Requisito: sesión y RBAC por recurso en cada ruta, con pruebas de autorización (F6, punto 3) |
| S-3 | Alta en live | `GET /api/realtime/stream?channel=conv:<uuid>` no comprueba sesión ni organización. Cualquiera que conozca el UUID de una conversación recibe sus eventos en vivo. Verificado por lectura del código: la ruta solo valida el formato del canal. Los UUID de fixtures son predecibles (`e0000000-…`). | Abierto. Requiere autenticación y comprobación de que la conversación pertenece a la organización de la sesión |
| S-4 | Media | `/admin/health` no tiene autenticación. Solo muestra estados y conteos. Comprobado por prueba: no aparecen nombres de contactos, identificadores de organización, URLs de conexión ni nombres de variables de secreto. | Aceptado con aviso visible en la página. No exponer públicamente antes de E12 |
| S-5 | Media | `/api/realtime/token` devuelve el token fijo `mock-realtime-token`. | Abierto. Depende de la decisión sobre Ably |
| S-6 | Media | No hay redacción de logs (pino `redact`) ni `beforeSend` de Sentry. `pino` solo aparece en `.env.example`. F0, punto 17. | Abierto |
| S-7 | Media | `env.ts` no valida `SETUP_TOKEN` ni `AI_BUDGET_USD_DAILY` (documentados en `docs/06`). `env.ts` exige `ABLY_*` en live aunque realtime no esté decidido. | Abierto, ligado a la decisión de Ably y al asistente `/setup` |
| S-8 | Pendiente | El asistente `/setup` no existe. Cuando exista debe comparar `SETUP_TOKEN` en tiempo constante y limitar a 5 intentos por minuto (`docs/06`, sección 3.2). | Pendiente |

**Verificado sin hallazgos:**

- No hay claves con formato real (`sk-ant-`, `AKIA`, `ghp_`, `xox*`, `AIza`, `EAA`) en archivos versionados. La única coincidencia es la expresión regular de `packages/llm-provider/test/guardas.test.ts`.
- No hay bloques PEM versionados.
- Los literales de secreto que sí existen son de prueba y están marcados: `APP-SECRET-FALSO-SOLO-PRUEBAS`, `VERIFY-TOKEN-FALSO-SOLO-PRUEBAS`, `secreto-de-prueba-mock`.
- Las URL con credenciales solo aparecen como placeholder en `.env.production.example` y en un mensaje de error de prueba sin credenciales reales.
- `.gitignore` cubre `.env.local`, `apps/web/.env.local`, `.env.production` y `*.local`. `.env.production.example` no está ignorado, y es lo previsto.
- Solo `.env.example` está versionado como archivo de entorno.
- CI ejecuta gitleaks (`.github/workflows/ci.yml`, job `gitleaks`) con `.gitleaks.toml`. **gitleaks no está instalado localmente**, así que no se ha ejecutado.
- `simulate-inbound` queda cerrado fuera de mock (cierre 6a).

## 3. Decisiones y acciones del titular

| Elemento | Qué decidir o hacer | Referencia |
|---|---|---|
| Ably o SSE propio | Decidir. Doc 03 descarta SSE propio; el bus actual está en memoria del proceso | `e6-jobs-realtime.md` §9 |
| Better Auth | Confirmar que E12 lo incluye, y aprobar el modelo de roles. No implementado | `inconsistencias.md` I-04; S-2 |
| Jobs (D1) y realtime (D2) | Confirmar Inngest y el criterio de realtime | `docs/05`, decisiones pendientes |
| Límite diario de IA | Fijar `AI_BUDGET_USD_DAILY` y decidir si se persiste | `e9-motor-ia.md` §5 |
| Cuentas | Vercel, Neon, Inngest, Meta, proveedor LLM, y Ably si procede | `docs/deploy/checklist.md`, sección 0 |
| Claves | Generarlas con `openssl` y guardar la clave maestra en un gestor de contraseñas | S-1; checklist, sección 1 |
| Pruebas de carga y caos contra una instancia de pruebas | Autorizar y proveer la instancia | `docs/runbooks/carga.md`, `caos.md` |

## 4. Brechas técnicas que bloquean la instalación desde cero

Lo que el checklist marca como [X]:

1. Migrador contra `DATABASE_URL`: `packages/db` solo aplica migraciones a PGlite.
2. Asistente `/setup`: no existe.
3. Ruta del webhook de Meta en `apps/web` (E7).
4. UI de secretos de nivel 1: no existe.
5. Endpoint de token de Ably: pendiente de decisión.
6. Autenticación Better Auth y RBAC: diferidos.
7. Comando `pnpm secrets:rotate-master` y `db:migrate` en la raíz: no existen.

## 5. Verificación (registro del paso)

Entorno: `PATH=/home/airhon/.local/bin`, pnpm 9.15.9, node 26.13.0. Ejecutado sobre el árbol de trabajo compartido con E10 y E11, que tiene cambios sin confirmar.

| Comando | Resultado | Causa si falla |
|---|---|---|
| `pnpm typecheck` | **Falla** en `web` | Fuera de este paso: `apps/web/src/lib/api.ts` no incluye el código `INVALID_INPUT` que añadió core; `packages/core/src/pricing/rules.ts` y `sources/money.ts` usan literales BigInt con target < ES2020. Ninguno en archivos de E12 |
| `pnpm lint` | **Falla** en `@agency/core` | Fuera de este paso: `packages/core/src/sources/money.ts` (espacio irregular, error) y `packages/core/test/pricing.test.ts` (aviso). `web` lint: OK. `@agency/mock`: aviso en `test/repository-contract.test.ts` (E11) |
| `pnpm depcruise` | **OK** | 235 módulos, 657 dependencias, sin violaciones |
| `pnpm test` (turbo) | **Falla** | `@agency/db`: 3 pruebas de `migrations.test.ts` esperan 2 migraciones y 33 tablas; hay una tercera migración sin confirmar (`0002_crm_pipeline_segmentos`, E10/E11). `web`: fallo intermitente de `webServer` bajo turbo |
| `pnpm --filter @agency/core test` | OK | 18 archivos, incluido `env-production-example.test.ts` (7 pruebas) |
| `pnpm --filter @agency/mock test` | OK | 17 archivos |
| `pnpm --filter @agency/channel-cloud-api test` | OK | 6 archivos |
| `pnpm --filter @agency/llm-provider test` | OK | 2 archivos |
| `pnpm --filter web test` (Playwright, ejecutado solo) | **OK, 48 pruebas** | 37 previas y 11 nuevas (`admin-health.spec.ts`, `admin-simulate-gate.spec.ts`) |
| Sintaxis de k6 (`node --check` sobre copias `.mjs`) | OK | k6 no instalado; no se ejecutaron los scripts |
| `simulate-inbound` con `DATA_MODE=live`, `NODE_ENV=development` (servidor temporal) | **404**, `NOT_FOUND` | Comprobado por HTTP |
| `/admin/health` con `DATA_MODE=live` sin variables completas (servidor temporal) | 200, estado "Error" de configuración | Comportamiento previsto. No se ha comprobado con todas las variables live |

## 6. Lo no verificado

- Ninguna instalación real en Vercel, Neon, Inngest, Ably o Meta.
- Ningún runbook ejecutado en ejercicio. Los comandos de los runbooks se han revisado contra el repositorio, no se han corrido como ejercicio.
- k6 no se ha ejecutado.
- gitleaks no se ha ejecutado localmente.
- El 404 de `simulate-inbound` se ha comprobado por HTTP solo en modo live sin claves. `/admin/health` en live completo solo tiene cobertura de lectura de código.
- El comando de `inngest dev` y los procedimientos de Vercel, Neon y Meta marcados [V] en el checklist no están verificados.
- Los tests de `@agency/db` y `typecheck`/`lint` de la raíz no están en verde por cambios de E10 y E11 sin confirmar. Hay que volver a ejecutarlos cuando esas etapas cierren.
