# Checklist de despliegue de una instancia (E12)

**Estado:** borrador verificado sin cuentas. **Nada de esta lista se ha ejecutado contra servicios reales.** Su objetivo es que el titular y una persona que no participó en el desarrollo sepan qué hacer, en qué orden, y qué falta.

**Leyenda**

- **[T]** Requiere al titular: cuenta, valor secreto o decisión.
- **[R]** Lo hace el repositorio en local, sin cuentas.
- **[V]** Comando o procedimiento de un servicio externo que **no se ha verificado** en este repositorio. Verificar en la documentación vigente antes de usarlo.
- **[X]** Bloqueante: el repositorio todavía no lo soporta. No se puede completar hasta implementarlo.

Fuentes: `docs/06-instalacion-y-secretos.md`, `docs/07-plan-maestro.md` (E12, §2.2 y §2.3), `docs/05-plan-implementacion.md` (F6).

---

## 0. Decisiones y cuentas (titular) [T]

| Elemento | Quién | Estado |
|---|---|---|
| Realtime: Ably o SSE propio | Titular | **Decidido: Ably**, implementado con cliente simulado (`docs/decisions/e6-jobs-realtime.md` §13). Falta la cuenta y la validación con Ably real (§5) |
| Jobs: Inngest o Trigger.dev (D1) | Titular | Recomendación: Inngest (`docs/05`, decisiones pendientes) |
| Realtime (D2) | Titular | Ligado al punto de Ably |
| Auth: Better Auth en E12 | Titular | **Parcial.** Cerrado: adaptador Drizzle de Better Auth, migración `0003_better_auth`, roles desde `memberships`, guardas de `/inbox`, `/api/inngest` y de las rutas de API (`docs/decisions/e12-seguridad.md`, E1 a E4). **Abierto: verificar el login live contra Neon** (en Postgres local con `DATABASE_URL` ya inicia sesión). Confirmar el mapa de roles (`inconsistencias.md`, I-04) |
| Alta de usuarios y membresías | Titular | **Pendiente.** No hay pantalla ni comando de alta; el registro público está deshabilitado. Sin alta nadie puede entrar en live. Decidir invitación, alta manual o enlace mágico |
| Límite diario de IA (`AI_BUDGET_USD_DAILY`) | Cliente | Por definir. **No validado por `env.ts`** |
| Cuenta de Vercel (plan de pago para uso comercial) | Titular | Verificar términos vigentes |
| Cuenta de Neon, Inngest, Ably, Meta for Developers | Titular | Crear a nombre de quien opera la instancia |
| Proveedor de LLM y su clave | Titular | Verificar nombres de modelo antes (`docs/decisions/e9-motor-ia.md` §5) |
| Sentry y Langfuse (opcionales) | Titular | Opcionales |

Herramientas locales: `gh`, `node` (`.nvmrc`, LTS), `pnpm` 9.15.9 (pnpm 12 no sirve, `inconsistencias.md` I-03), `openssl`. Las versiones de las herramientas de servicio se verifican al instalar [V].

---

## 1. Repositorio y claves [R]

1. Hacer fork del repositorio y clonarlo. [T]
2. `pnpm install --frozen-lockfile` y, en orden: `pnpm typecheck`, `pnpm test`, `pnpm lint`, `pnpm depcruise`. [R]
3. **Cerrado (S-1, `docs/decisions/e12-seguridad.md`):** `pnpm setup:keys` genera claves aleatorias y no sobrescribe `.env.local` sin `--force` y confirmación. Para una instancia real, preferir el comando de `openssl` (sigue siendo válido):

   ```bash
   openssl rand -base64 32   # ENCRYPTION_MASTER_KEY (32 bytes en base64, como exige el módulo de cifrado)
   openssl rand -base64 32   # AUTH_SECRET
   openssl rand -hex 32      # SETUP_TOKEN
   ```

   Verificar que `ENCRYPTION_MASTER_KEY` decodifica a 32 bytes: `echo -n "$VALOR" | base64 -d | wc -c` debe dar `32`. [R]
4. Guardar `ENCRYPTION_MASTER_KEY` en un gestor de contraseñas **antes** de cargarla en Vercel. Perderla implica perder todos los secretos de nivel 1 (`docs/06`, sección 4.3). [T]

---

## 2. Neon (base de datos) [T]

1. Crear el proyecto de Neon en la cuenta del cliente. [T][V]
2. Crear ramas: producción, y pruebas/preview si hay ciclo de desarrollo. [T][V]
3. Copiar la cadena de conexión con `sslmode=require`. Cargarla en Vercel como `DATABASE_URL`, marcada como sensible. [T]
4. **Migraciones:** `packages/db` solo tiene `db:migrate` contra PGlite local (`PGLITE_DATA_DIR`). No existe todavía un migrador contra `DATABASE_URL`. [X] La migración `0003_better_auth` crea las tablas de Better Auth y la función `app_membership_for_user`; debe aplicarse antes que cualquier login. Su comprobación en Neon (propietario de la función que puede leer `memberships` con RLS) está pendiente [X]. El comando de `docs/06`, sección 7 (`pnpm db:migrate` en la raíz) tampoco existe; el script real es `pnpm --filter @agency/db db:migrate`.
5. Comprobar las migraciones de RLS (`packages/db/drizzle/0001_rls_tenant_isolation.sql`). La prueba de aislamiento entre organizaciones contra Postgres real está pendiente de E5 en live. [X]
6. Copias y restauración (F6, punto 4): prueba de restauración cronometrada en una rama de Neon. Procedimiento vigente de Neon: [V]. Tiempo objetivo: definirlo el titular.

---

## 3. Vercel (aplicación) [T]

1. Importar el fork en Vercel. Proyecto de Next.js con el directorio raíz en `apps/web` (configuración de monorepo) [V].
2. Cargar las variables de producción de `.env.production.example` (sección 8 de este documento), marcadas como sensibles, en el entorno **Production**. [T]
3. Variables que Vercel puede inyectar con sus integraciones (Neon, Inngest): usarlas si están disponibles [V].
4. **No definir `DATA_MODE=mock` en Production.** `env.ts` impide el arranque (`packages/core/test/env-production-example.test.ts` lo comprueba).
5. Dominio propio con HTTPS. `APP_URL` debe coincidir con él (`env.ts` exige una URL válida). [T]
6. Desplegar. Confirmar en el registro de build que el paso de migración no falla (ver punto 2.4: hoy no existe; [X]).
7. **Asistente (parcial, `docs/decisions/e12-setup.md`).** En la terminal, `pnpm setup:instance` verifica node y pnpm, genera las claves que faltan, pide DATABASE_URL y APP_URL (se guardan en `.env.local`, fuera de Git) y lista lo que falta para live. Con `--check` solo valida. Después, en el navegador, `/setup` (en producción, `/setup?token=<SETUP_TOKEN>`) muestra la misma comprobación y los pasos del titular; es de solo lectura. **[X] Falta:** el estado de instalación (`installation`, sin driver de Neon), la creación del propietario y la pantalla de datos de la instancia (`docs/06`, sección 3.2, pasos 3 a 7).
8. Retirar `SETUP_TOKEN` de Vercel cuando el asistente esté completo. [T]
9. `/admin/health`: solo administradores (E12, hallazgo B); sin sesión de admin responde 404. Sigue sin funcionar en live hasta el driver de base de Neon [X].
10. `/inbox`: sin sesión redirige a `/acceso` en live (cerrado, E12 E3). El formulario de `/acceso` inicia sesión con `DATABASE_URL` (probado en Postgres local; Neon pendiente [X]).

Rollback de la aplicación: volver a la versión anterior desde el panel de Vercel [V]. No revertir migraciones de base: son hacia adelante (`docs/06`, sección 7).

---

## 4. Inngest (jobs) [T]

1. Crear la cuenta y la aplicación en Inngest a nombre del cliente. [T][V]
2. Cargar `INNGEST_SIGNING_KEY` e `INNGEST_EVENT_KEY` en Vercel (o usar la integración). [T]
3. Sincronizar la aplicación con la ruta `/api/inngest` de la instancia. Procedimiento de sincronización: [V].
4. Funciones registradas en `apps/web/src/lib/inngest/functions`: `process-inbound`, `outbox-relay`, `inbound-reconcile`, `source-sync` y `ai-pipeline`.
   - `ai-pipeline` está cableada (E9): ejecuta `runAiRequest` con LLM simulado en mock. Su proveedor real no se ha probado (`docs/decisions/e9-motor-ia.md` §5).
   - `source-sync` sigue como stub que devuelve `NOT_IMPLEMENTED` (`docs/decisions/e6-jobs-realtime.md` §1). No esperar sincronizaciones reales hasta E10.
   - **Cerrado (E12, E4):** en live, `/api/inngest` solo acepta peticiones firmadas con `INNGEST_SIGNING_KEY`. Sin firma, 401. Verificar la clave con una sincronización real [T].
5. Servidor de desarrollo `inngest dev` para `local`: no se ha ejecutado en este entorno; verificar la forma de arrancarlo en la documentación vigente [V].

---

## 5. Ably (realtime) [T]

**Estado:** el adaptador (`packages/realtime-ably`) y el token con capacidades restringidas están implementados y probados con un cliente simulado (`docs/decisions/e6-jobs-realtime.md` §13). **Nada de esta sección se ha verificado con Ably real.** Sin cuenta, la instancia sigue en `REALTIME_MODE=sse`.

1. [T] Crear la cuenta de Ably a nombre del titular, con una cuenta de desarrollo para las pruebas. [V] Comprobar límites y términos del plan vigente.
2. [T] Crear una aplicación de desarrollo separada de la de producción. [V] Nombres de pantallas y pasos en el panel vigente.
3. [T] Crear una API key de desarrollo. Debe poder publicar y suscribirse en `org:*` y `conv:*`, y firmar TokenRequest. [V] Qué capacidades exige la firma de TokenRequest en el panel vigente. No reutilizar la clave de producción.
4. [T] Guardar la clave en el gestor de variables del titular (Vercel, marcada como sensible, en el entorno que corresponda) y en un gestor de contraseñas. **Nunca** en el repositorio, en `.env.example`, en capturas ni en un chat.
5. [T] Para pruebas locales, en `.env.local` (fuera de Git): `DATA_MODE=live`, `REALTIME_MODE=ably` y `ABLY_API_KEY=<valor del gestor>`. Hace falta también Postgres (`DATABASE_URL`) y el resto del nivel 0.
6. [X] `env.ts` exige además `ABLY_PUBLIC_KEY` y `ABLY_SECRET`, que el adaptador no usa. Cargarlas hasta que se quite el requisito.
7. [V] Comprobación pendiente con la cuenta real: con una sesión válida, `GET /api/realtime/token` devuelve `tokenRequest` con `capability` solo para `org:{id}:inbox` y las conversaciones pedidas; una sesión de otra organización recibe 403; sin sesión, 401. Publicar un `message.created` y verlo en el canal `conv:{id}` del panel.
8. [X] La bandeja todavía no se suscribe a Ably: usa SSE. Con `REALTIME_MODE=ably`, el stream SSE no recibe eventos. Mientras tanto, usar `sse`.
9. [T] Rotar o revocar la clave en el panel de Ably si se expone, y actualizar el gestor de variables.

## 6. Meta for Developers (WhatsApp Cloud API) [T]

1. Crear la aplicación en Meta for Developers, a nombre del titular. Verificar requisitos de verificación de empresa para producción [V].
2. Añadir el producto WhatsApp y el número de prueba. Registrar destinatarios de prueba. [T][V]
3. Callback del webhook: `APP_URL` + la ruta del webhook. **[X] La ruta HTTP del webhook no existe en `apps/web`** (es E7). El verificador y el handler están en `packages/channel-cloud-api`.
4. Verificación de suscripción: el token de verificación no tiene variable en `env.ts`; hay que definir dónde se guarda antes de activar el webhook [X].
5. Guardar en la UI de secretos (nivel 1, `docs/06` sección 2.2), no en variables de Vercel:
   - `channel.cloud_api.app_secret` (firma de webhooks). Validación de la UI: [X] (la UI de secretos no existe todavía).
   - `channel.cloud_api.access_token`. [T]
6. Plantillas de mensajes de prueba aprobadas por Meta, si se envía fuera de la ventana de 24 h. [T][V]

---

## 7. Proveedor de LLM [T]

1. Crear la cuenta del proveedor y la clave, a nombre del cliente. [T]
2. Guardar `ai.<proveedor>.api_key` en la UI de secretos. [X] (UI pendiente)
3. Verificar los nombres de modelo y los precios antes de activar (`docs/decisions/e9-motor-ia.md` §5). No se han probado contra el proveedor real. [V]
4. Fijar el límite diario (`AI_BUDGET_USD_DAILY`). Aviso: no está validado por `env.ts` ni persistido. [X]

---

## 8. Variables de producción

Lista completa en `.env.production.example`. Resumen:

| Variable | Origen | Cuándo |
|---|---|---|
| `NODE_ENV=production`, `DATA_MODE=live`, `CHANNEL_MODE=real` | Fijas | Siempre |
| `DATABASE_URL` | Neon | Nivel 0, validada |
| `ENCRYPTION_MASTER_KEY` | `openssl rand -base64 32` | Nivel 0, validada |
| `AUTH_SECRET` | `openssl rand -base64 32` | Nivel 0, validada. Better Auth la usa en el login live |
| `APP_URL` | Dominio del cliente | Nivel 0, validada |
| `INNGEST_SIGNING_KEY`, `INNGEST_EVENT_KEY` | Inngest | Nivel 0, validadas. La clave de firma es obligatoria para `/api/inngest` en live |
| `ABLY_API_KEY` | Ably (cuenta de desarrollo, §5) | Nivel 0 en live. La usa el adaptador con `REALTIME_MODE=ably` |
| `ABLY_PUBLIC_KEY`, `ABLY_SECRET` | Ably | Nivel 0 en live por `env.ts`, aunque el adaptador no las usa [X] |
| `REALTIME_MODE` | Fijo | `sse` (por defecto) o `ably` (requiere `DATA_MODE=live`) |
| `SETUP_TOKEN` | `openssl rand -hex 32` | Doc 06, no validada. Retirar tras la instalación |
| `AI_BUDGET_USD_DAILY` | Cliente | Doc 06, no validada ni persistida |
| `LOG_LEVEL`, `SENTRY_DSN`, `LANGFUSE_*` | Opcionales | Nivel 2 |
| Claves de canal, IA, fuentes | UI de secretos (nivel 1) | No son variables de Vercel |

**Prohibido en producción:** `DATA_MODE=mock`, `MOCK_SCENARIO` y cualquier valor de ejemplo.

---

## 9. Ejercicio de E12 (aceptación) [X]

Puerta de E12 (`docs/07`): una persona que no participó en el desarrollo completa la instalación sin ayuda, en el tiempo que fijen los responsables. Pendiente, con las dependencias de las secciones 3 a 7.

- [ ] Instalación en un proyecto de Vercel y una base de Neon nuevos, siguiendo solo este documento y `docs/06`.
- [ ] Alta de la primera cuenta de administrador y inicio de sesión real en `/acceso` (pendiente de driver de base y de alta).
- [ ] Asistente `/setup` completo: existen la comprobación de nivel 0, la guía y `pnpm setup:instance`; faltan el estado de instalación y la creación del propietario (`docs/decisions/e12-setup.md`).
- [ ] Prueba de restauración de backup (cronometrada).
- [ ] Carga con k6 contra una instancia de pruebas (`docs/runbooks/carga.md`).
- [ ] Caos en el entorno de pruebas (`docs/runbooks/caos.md`, escenarios C5 a C9 pendientes).
- [ ] Cada runbook de `docs/runbooks/` ejecutado en un ejercicio.
- [ ] Revisión de seguridad con las brechas de `docs/decisions/e12-endurecimiento.md`.

---

## 10. Rollback general

1. Aplicación: volver a la versión anterior en Vercel [V].
2. Base: no revertir migraciones. Restaurar desde una rama o copia de Neon solo con autorización del titular [V].
3. Secretos: reactivar la versión anterior quitando `revoked_at`, solo si sigue vigente en el proveedor (`docs/06`, sección 4.2).
4. Clave maestra: no rotarla durante un incidente. La rotación (`docs/06`, sección 4.3) no existe todavía como script: `pnpm secrets:rotate-master` aparece en la documentación pero no en el repositorio. [X]
