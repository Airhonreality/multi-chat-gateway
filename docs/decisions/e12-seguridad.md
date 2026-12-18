# E12: cierre de hallazgos de seguridad (A a D y autenticación)

Estado: **cerrados los hallazgos A a D y los huecos de autenticación 1 a 4 (adaptador de Better Auth, roles desde membresías, guarda de `/inbox` y guarda de `/api/inngest`) en código y pruebas. Live sobre Postgres local (`DATABASE_URL`) probado de punta a punta para sign-in, sesión y bandeja. E12 sigue abierto**: su puerta exige una instalación real por una persona ajena al desarrollo (`docs/07-plan-maestro.md`, E12), y eso requiere cuentas y valores del titular. Neon no está verificado.

Complementa a `docs/decisions/e12-endurecimiento.md` (hallazgos S-1 a S-8). Este documento registra qué se cerró de los hallazgos que el paso E12 dejó abiertos, con su prueba, y qué sigue abierto.

## 1. Qué se cerró

| Id | Hallazgo | Cierre | Prueba |
|---|---|---|---|
| A | `scripts/setup-keys.ts` generaba valores fijos | Genera 32 bytes aleatorios (`node:crypto`) para la clave maestra y el secreto de sesión, y 32 bytes en hex para `SETUP_TOKEN`. No escribe un `.env.local` existente sin `--force` y una confirmación escrita (`SOBRESCRIBIR`); sin TTY, la confirmación falla. Escribe con modo `0600`. Imprime solo la huella (últimos 4 caracteres y longitud). | `apps/web/tests/e2e/auth-setup-keys.spec.ts`: dos ejecuciones dan valores distintos; sin `--force` no se sobrescribe y no se pide confirmación; `--force` sin confirmación no sobrescribe; la salida no contiene ningún valor completo. |
| B | Ninguna ruta de `apps/web` autenticaba | Guardia por ruta `requireSession(request, permiso)` en todas las rutas de inbox, CRM, realtime y la simulación. Sin sesión: 401 `UNAUTHENTICATED`. Sesión sin permiso: 403 `FORBIDDEN`. En mock, usuario fijo del puerto de sesión solo si `DATA_MODE=mock` y `NODE_ENV!=production`; `MOCK_SESSION_ROLE` permite probar el rol operador. En live, lectura de sesión con Better Auth 1.7.18 (versión exacta en `apps/web/package.json`). RBAC: `admin` (todo, incluida la simulación y `/admin/health`) y `operador` (bandeja, CRM y realtime). `/admin/health` responde 404 a quien no sea admin. | `auth-guard.spec.ts`: matriz de permisos; 401 en live para 12 rutas sin cookie (con y sin cookie inventada); operador recibe 403 en la simulación y 404 en `/admin/health`. |
| C | El stream de realtime no comprobaba la organización | Tras la guardia, `GET /api/realtime/stream` comprueba que la conversación del canal existe en la organización de la sesión. Si no, 403 `CHANNEL_FORBIDDEN`, igual para "de otra organización" que para "no existe". `buildInboxView`, `viewAfter` y las rutas de mutación usan `session.organizationId` en lugar de `DEMO_ORG_ID`. | `auth-tenancy.spec.ts`: conversación de Carpintería consultada con el id de Fundación (los dos fixtures) -> denegada; propia -> permitida; HTTP -> 403 `CHANNEL_FORBIDDEN`. |
| D | Sin redacción de logs | `apps/web/src/lib/log/`: `redact` (por nombre de campo: token, secret, password, apiKey, authorization, cookie, masterkey, etc.; por patrón: cabeceras Bearer, claves `sk-`, `AKIA`, `ghp_`, etc., y teléfonos, que dejan solo los 2 últimos dígitos). Los UUID, fechas y números cortos no se tocan. `logger` emite JSON ya redactado. Puntos de log: denegaciones de la guardia (con ruta sin query), fallo de lectura de sesión y configuración de nivel 0 no válida en `/admin/health`. | `auth-log-redaction.spec.ts`: claves, anidados, errores, patrones y ninguna línea emitida contiene secretos ni teléfonos completos. |
| E1 | Better Auth en live no tenía adaptador de base (todas las rutas 401) | Adaptador Drizzle de Better Auth sobre el esquema de `packages/db` (`apps/web/src/lib/auth/better-auth.ts`, `authStoreFor`). Tablas `user`, `session`, `account`, `verification` en `packages/db/src/auth-schema.ts` y migración `0003_better_auth.sql`. Ids de usuario uuid generados en la aplicación (`memberships.user_id` es uuid). Sin RLS: ver sección 4. | `packages/db/test/auth-schema.test.ts`: esquema desde cero en PGlite, usuario, cuenta y sesión creados y leídos, correo único, borrado en cascada, `app_user` sin acceso a `session` ni `account`. `auth-better-auth.spec.ts`: alta, inicio de sesión por contraseña, lectura de la sesión, contraseña incorrecta sin cookie. |
| E2 | Sin rol ni organización en la sesión | La sesión se construye en cada lectura desde `memberships` (función `app_membership_for_user`, migración 0003). Mapa `owner` -> admin, `agent` -> operador, `viewer` -> sin acceso (`MEMBERSHIP_ROLE_MAP`). Sin membresía activa, con varias, o solo `viewer`: no hay sesión (401). Membresías `invited` o `disabled` no cuentan. | `auth-better-auth.spec.ts`: owner -> admin, agent -> operador, viewer, sin membresía, invitada, deshabilitada y varias membresías -> sin sesión; sin membresía con cookie válida -> 401; operador sobre `admin:manage` -> 403, admin -> permitido. `packages/db/test/auth-schema.test.ts`: la función solo devuelve membresías activas del usuario pedido. |
| E3 | `/inbox` (página) sin guarda | `apps/web/src/app/inbox/page.tsx` llama a `resolveSession` y redirige a `/acceso?next=/inbox` si no hay sesión con `inbox:read`. En mock, el usuario fijo sigue entrando (solo `DATA_MODE=mock` y `NODE_ENV!=production`). La redirección ocurre antes de tocar el runtime. Nueva página `/acceso` (formulario de Better Auth) y ruta `/api/auth/[...all]` (503 sin base en live, 404 en mock). | `auth-inbox-guard.spec.ts`: en live, `/inbox` sin sesión responde 307/308 con cabecera `Location` hacia `/acceso`, y el navegador termina en el formulario; 503 al iniciar sesión sin base; 404 en mock; 200 en mock con admin y con operador. |
| E4 | `/api/inngest` sin guarda | `apps/web/src/lib/auth/inngest-guard.ts`: en live solo pasan peticiones firmadas con `INNGEST_SIGNING_KEY` (cabecera `x-inngest-signature`, HMAC-SHA256, caducidad de 5 minutos). En mock (no producción) la ruta queda abierta. Sin clave configurada, 401. | `auth-inngest-guard.spec.ts`: la firma calculada por el propio SDK instalado (`helpers/net.cjs`) se acepta; cuerpo alterado, clave distinta, marca caducada o cabecera ausente -> 401 y el manejador no se ejecuta; POST, PUT y GET sin firma en live -> 401 por HTTP; mock abierta; mock en producción vuelve a exigir firma. |

## 2. Qué sigue abierto

| Elemento | Estado | Motivo |
|---|---|---|
| Driver de base para live | **Parcial.** Live usa `DATABASE_URL` con el driver postgres.js del contenedor live. Probado contra Postgres 17 local; Neon sin verificar. | `auth-live-session.spec.ts`: sin sesión, `/inbox` redirige a `/acceso`; contraseña incorrecta sin cookie; alta, sign-in por formulario y lectura de sesión; `/inbox` carga desde Postgres. Requiere `DATABASE_URL` y se salta sin ella. |
| Función `app_membership_for_user` en Neon | **Abierto, no verificado.** | Es `SECURITY DEFINER` y lee `memberships`, que tiene RLS. En PGlite (superusuario) funciona. En Neon, si el propietario de la función no puede saltarse RLS, devuelve cero filas y la sesión falla cerrada (401): no abre acceso, pero bloquea el login. Comprobar antes de activar live. |
| Alta de usuarios y membresías | Abierto (titular) | No hay pantalla ni comando de alta. El registro público está deshabilitado. |
| Confirmación del mapa de roles | Abierto (titular) | `owner` -> admin, `agent` -> operador, `viewer` sin acceso (`lib/auth/policy.ts`, `inconsistencias.md` I-04). |
| Usuarios con varias membresías | Abierto | Sin sesión (401) hasta que exista un selector de organización. |
| Cierre de sesión en la interfaz | Abierto | La ruta de Better Auth existe, pero la bandeja no tiene botón de salir. |
| Límite de intentos de inicio de sesión | Abierto, no verificado | Better Auth tiene límites de tasa propios; no se han comprobado en este entorno. |
| Nombre de la tabla de usuarios | Abierto (documental) | La tabla se llama `user` (la fija Better Auth). `docs/02-datos.md` la nombra `users`. Corregir el documento de datos fuera de este paso. |
| `/api/realtime/token` | Abierto | Sigue devolviendo un token fijo de mock. La emisión de tokens de Ably depende de la decisión sobre Ably (`e6-jobs-realtime.md` §9). |
| `env.ts` (S-7) | Abierto | No valida `SETUP_TOKEN` ni `AI_BUDGET_USD_DAILY`. Fuera de este paso (`packages/core`). |
| `packages/mock/src/crypto.ts` | Abierto, solo mock | Si falta `ENCRYPTION_MASTER_KEY`, usa una clave de desarrollo fija. Solo se usa en mock, que `env.ts` impide en producción. |
| Logs fuera de `apps/web` | Abierto | `packages/*` no pasa por el logger. No hay pino ni Sentry en el repositorio todavía. |
| Asistente `/setup` (S-8) | Pendiente | No existe. |
| Verificación de firma del webhook de WhatsApp (E7) | Fuera de este paso | `/api/webhooks/**` no se ha tocado aquí. |

## 3. Lo que requiere al titular

1. Confirmar el mapa de roles desde `memberships` (`owner` -> admin, `agent` -> operador, `viewer` sin acceso).
2. Verificar el login live contra Neon con `DATABASE_URL` de la instancia. Aprobar la migración `0003_better_auth` en la base de la instancia. Sin esto, live no tiene login en producción.
3. Decidir cómo se dan de alta las personas: invitación, alta manual o enlace mágico. Hasta entonces, nadie puede entrar en live.
4. Cargar `INNGEST_SIGNING_KEY` real (la de Inngest, no un valor de ejemplo). Sin ella, `/api/inngest` responde 401 en live.
5. Generar las claves de la instancia real con `openssl` o `pnpm setup:keys`, y guardar `ENCRYPTION_MASTER_KEY` en un gestor de contraseñas (`docs/deploy/checklist.md`, sección 1).
6. Verificación de firma del webhook de E7 y revisión de `/api/webhooks/**` y `lib/inngest/**`: responsabilidad de quien trabaja en esas rutas.

## 4. Decisiones de implementación

- **Adaptador en `apps/web`, esquema y migración en `packages/db`.** `apps/web` no puede importar `drizzle-orm` (regla `web-no-drivers-de-base-de-datos`). El adaptador recibe la instancia Drizzle inyectada: PGlite en pruebas, y el driver de Neon en live cuando exista.
- **Tablas de Better Auth sin RLS.** `user`, `session`, `account` y `verification` no llevan `organization_id`: la identidad es global, y una persona puede tener membresías en varias organizaciones. Se protegen de otra forma: el rol `app_user` no tiene ningún privilegio sobre ellas (`REVOKE` explícito en 0003, probado en `auth-schema.test.ts`), y solo la conexión de servicio las lee. Las contraseñas se guardan como hash de Better Auth. La prueba de RLS de `migrations.test.ts` solo mira tablas con `organization_id`, así que estas no entran en ella.
- **Membresías por función `SECURITY DEFINER`.** La sesión necesita las membresías antes de elegir organización. `app_membership_for_user` es la única vía de lectura, sin privilegio para `app_user`. Si el propietario no pudiera saltarse RLS, la función devuelve cero filas (401), así que el fallo es cerrado.
- **El rol no se guarda en el usuario de Better Auth.** La fuente de verdad es `memberships`, leída en cada petición. Así un cambio de rol o una baja surte efecto sin invalidar sesiones.
- **Ids de usuario uuid generados en la aplicación.** `memberships.user_id` es uuid. `advanced.database.generateId: "uuid"` delega el id en la base, y Better Auth no lo rellena con el adaptador Drizzle (comprobado: la inserción de sesión falla). Por eso se usa `() => randomUUID()`.
- **Guardas por ruta y por página.** Las rutas de API usan `requireSession`. `/inbox` usa `decideAccess` con el mismo permiso y redirige. `/api/inngest` usa `guardInngestRequest`. Ninguna guarda depende de `middleware.ts`, que no existe.
- **Firma de Inngest propia y comprobada contra el SDK.** La comprobación del SDK depende de `mode` y de `INNGEST_DEV`. La guarda de E12 no depende de esas variables: en live exige firma aunque alguien active el modo de desarrollo. Las pruebas usan la función de firma del SDK instalado como referencia.
- **Desarrollo local con jobs.** En `DATA_MODE=live` la guarda exige firma. El servidor de desarrollo de Inngest no envía firma (no verificado en este entorno): para desarrollo local con jobs, usar `DATA_MODE=mock`.
- **Mock solo fuera de producción.** El usuario fijo, la ruta de Better Auth (404) y la apertura de `/api/inngest` dependen de `DATA_MODE=mock` y `NODE_ENV!=production`.
- **Fail-closed.** Sin almacén de base, sin `AUTH_SECRET` o `APP_URL`, sin clave de Inngest, o con un error de lectura: no hay sesión (401), y la ruta de acceso responde 503.
- **Cuenta activa visible.** El pie de la barra lateral y del menú móvil muestra el correo, el nombre de la organización activa (con su id) y el rol de la sesión (`apps/web/src/app/cuenta-activa.tsx`, datos de `apps/web/src/lib/auth/cuenta-activa.ts`), para comprobar con qué cuenta y en qué organización se ha entrado; sin sesión no se muestra nada. El nombre de la organización se lee con `InstanceRepository.getOrganization` (contexto de tenant, RLS); si la lectura falla, el bloque muestra el id.
- **Respuestas iguales para "no existe" y "otra organización"** (403 en realtime), para no revelar identificadores de otras organizaciones.
- **Rutas de API no tocadas** salvo para añadir guardias y usar la organización de la sesión: `api/webhooks/**`, `lib/inngest/functions.ts` y `packages/core/src/use-cases/**` quedan fuera de este paso.

## 5. Verificación

Entorno: `PATH=/home/airhon/.local/bin`, pnpm 9.15.9, sin red.

| Comando | Resultado |
|---|---|
| `pnpm --filter @agency/db test` | OK: 11 archivos, 108 pruebas. Incluye migraciones desde cero (4 aplicadas, 38 tablas), esquema de Better Auth y membresías |
| `pnpm --filter web test` (Playwright, diez servidores) | OK: 157 de 157 en dos ejecuciones completas. Ver nota de `bandeja.spec.ts` en la sección 6 |
| `pnpm typecheck` (raíz, 8 tareas) | OK |
| `pnpm lint` (raíz, 8 tareas) | OK |
| `pnpm depcruise` | OK, sin violaciones (296 módulos, 856 dependencias) |

## 6. Lo no verificado

- **Ninguna instalación real.** No hay login probado en un navegador contra una base real. La página `/acceso` se prueba en su respuesta HTTP; el flujo completo de inicio de sesión se prueba con la API de Better Auth sobre PGlite.
- **Neon.** La migración `0003` y la función `app_membership_for_user` no se han aplicado a Neon. Su comportamiento bajo RLS en Neon no está comprobado (sección 2).
- **Firma de Inngest.** La firma se verifica contra la función de firma del SDK instalado, no contra el servicio de Inngest (sin red).
- **Verificación de correo.** Better Auth la deja desactivada por defecto en este proyecto. No se ha evaluado si debe activarse.
- **Límites de intentos.** No se han comprobado los límites de tasa de Better Auth en el endpoint de inicio de sesión.
- **Prueba intermitente.** En dos de cuatro ejecuciones completas de `pnpm --filter web test`, una o dos pruebas de `bandeja.spec.ts` ("Envío y estados de entrega") fallaron por el tiempo de espera de 5 s de Playwright, mientras diez servidores de Next compilaban a la vez. Aisladas, y en las dos últimas ejecuciones completas, pasan. No se ha comprobado si la falla ya existía antes de estos cambios.
- **Canal ajeno con datos reales en HTTP.** Sigue sin probarse (ver la sección 1, C).
