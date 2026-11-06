# E12: cierre de hallazgos de seguridad (A a D)

Estado: **cerrados los hallazgos A a D en código y pruebas. E12 sigue abierto**: su puerta exige una instalación real por una persona ajena al desarrollo (`docs/07-plan-maestro.md`, E12), y eso requiere cuentas y valores del titular.

Complementa a `docs/decisions/e12-endurecimiento.md` (hallazgos S-1 a S-8). Este documento registra qué se cerró de los hallazgos que el paso E12 dejó abiertos, con su prueba, y qué sigue abierto.

## 1. Qué se cerró

| Id | Hallazgo | Cierre | Prueba |
|---|---|---|---|
| A | `scripts/setup-keys.ts` generaba valores fijos | Genera 32 bytes aleatorios (`node:crypto`) para la clave maestra y el secreto de sesión, y 32 bytes en hex para `SETUP_TOKEN`. No escribe un `.env.local` existente sin `--force` y una confirmación escrita (`SOBRESCRIBIR`); sin TTY, la confirmación falla. Escribe con modo `0600`. Imprime solo la huella (últimos 4 caracteres y longitud). | `apps/web/tests/e2e/auth-setup-keys.spec.ts`: dos ejecuciones dan valores distintos; sin `--force` no se sobrescribe y no se pide confirmación; `--force` sin confirmación no sobrescribe; la salida no contiene ningún valor completo. |
| B | Ninguna ruta de `apps/web` autenticaba | Guardia por ruta `requireSession(request, permiso)` en todas las rutas de inbox, CRM, realtime y la simulación. Sin sesión: 401 `UNAUTHENTICATED`. Sesión sin permiso: 403 `FORBIDDEN`. En mock, usuario fijo del puerto de sesión solo si `DATA_MODE=mock` y `NODE_ENV!=production`; `MOCK_SESSION_ROLE` permite probar el rol operador. En live, lectura de sesión con Better Auth 1.7.18 (versión exacta en `apps/web/package.json`). RBAC: `admin` (todo, incluida la simulación y `/admin/health`) y `operador` (bandeja, CRM y realtime). `/admin/health` responde 404 a quien no sea admin. | `auth-guard.spec.ts`: matriz de permisos; 401 en live para 12 rutas sin cookie (con y sin cookie inventada); operador recibe 403 en la simulación y 404 en `/admin/health`. |
| C | El stream de realtime no comprobaba la organización | Tras la guardia, `GET /api/realtime/stream` comprueba que la conversación del canal existe en la organización de la sesión. Si no, 403 `CHANNEL_FORBIDDEN`, igual para "de otra organización" que para "no existe". `buildInboxView`, `viewAfter` y las rutas de mutación usan `session.organizationId` en lugar de `DEMO_ORG_ID`. | `auth-tenancy.spec.ts`: conversación de Carpintería consultada con el id de Fundación (los dos fixtures) -> denegada; propia -> permitida; HTTP -> 403 `CHANNEL_FORBIDDEN`. |
| D | Sin redacción de logs | `apps/web/src/lib/log/`: `redact` (por nombre de campo: token, secret, password, apiKey, authorization, cookie, masterkey, etc.; por patrón: cabeceras Bearer, claves `sk-`, `AKIA`, `ghp_`, etc., y teléfonos, que dejan solo los 2 últimos dígitos). Los UUID, fechas y números cortos no se tocan. `logger` emite JSON ya redactado. Puntos de log: denegaciones de la guardia (con ruta sin query), fallo de lectura de sesión y configuración de nivel 0 no válida en `/admin/health`. | `auth-log-redaction.spec.ts`: claves, anidados, errores, patrones y ninguna línea emitida contiene secretos ni teléfonos completos. |

## 2. Qué sigue abierto

| Elemento | Estado | Motivo |
|---|---|---|
| Better Auth en live: adaptador de base | **Abierto.** Hoy live responde 401 a todo. | No existen en `packages/db` las tablas de Better Auth (`user`, `session`, `account`, `verification`) ni conexión a Neon. Sin ellas no hay login. Pendiente de E5 en live y de la migración correspondiente. |
| Vinculación de usuarios a `memberships` | Abierto | La sesión live lee organización, membresía y rol de campos del usuario (`input: false`). Falta asignarlos desde `memberships` (`owner` -> admin, `agent` -> operador, `viewer` sin acceso; mapa en `apps/web/src/lib/auth/policy.ts`). |
| Registro y alta de usuarios | Abierto | `disableSignUp: true`. No hay pantalla ni flujo de invitación. Lo define el titular. |
| Páginas de `apps/web` (`/inbox`) | Abierto | La guardia cubre las rutas de API. La página `/inbox` no exige sesión; en live hoy falla al no haber runtime live. No hay `middleware.ts`. |
| `/api/inngest` y `/api/webhooks/**` | Fuera de este paso | Ni tienen sesión (son de otros sistemas). Su protección es la firma del proveedor. La verificación de firma del webhook de E7 no es de este paso. |
| `/api/realtime/token` | Abierto | Sigue devolviendo un token fijo de mock. La emisión de tokens de Ably depende de la decisión sobre Ably (`e6-jobs-realtime.md` §9). |
| `env.ts` (S-7) | Abierto | No valida `SETUP_TOKEN` ni `AI_BUDGET_USD_DAILY`. Fuera de este paso (`packages/core`). |
| `packages/mock/src/crypto.ts` | Abierto, solo mock | Si falta `ENCRYPTION_MASTER_KEY`, usa una clave de desarrollo fija. Solo se usa en mock, que `env.ts` impide en producción. Fuera de este paso (`packages/mock`). |
| Logs fuera de `apps/web` | Abierto | `packages/*` no pasa por el logger. No hay pino ni Sentry en el repositorio todavía. |
| Asistente `/setup` (S-8) | Pendiente | No existe. |

## 3. Lo que requiere al titular

1. Decidir el modelo de roles (`admin`, `operador`) y confirmar el mapa desde `memberships` (`owner`, `agent`, `viewer`). Ver `inconsistencias.md`, I-04.
2. Elegir el adaptador de base de Better Auth para live (Neon) y autorizar la migración de sus tablas. Sin esto, live no tiene login.
3. Decidir si el registro de usuarios es por invitación, alta manual o enlace mágico.
4. Generar las claves de la instancia real con `openssl` o `pnpm setup:keys`, y guardar `ENCRYPTION_MASTER_KEY` en un gestor de contraseñas (`docs/deploy/checklist.md`, sección 1).
5. Verificación de firma del webhook de E7 y revisión de `/api/inngest`: responsabilidad de quien trabaja en `apps/web/src/app/api/webhooks/**` y `lib/inngest/**`.

## 4. Decisiones de implementación

- **Guardias por ruta y no middleware.** Cada manejador llama a `requireSession` antes de tocar el runtime. La lógica de decisión (`decideAccess`, `mockSessionEnabled`, `conversationInOrganization`) es pura y se prueba sin servidor. Un `middleware.ts` quedaría como capa adicional, sin sustituir a estas guardias.
- **Fail-closed.** Si la lectura de sesión falla o no hay adaptador, no hay sesión: 401.
- **Respuestas iguales para "no existe" y "otra organización"** (403 en realtime), para no revelar identificadores de otras organizaciones.
- **Rutas de API no tocadas** salvo para añadir guardias y usar la organización de la sesión: `api/webhooks/**`, `lib/inngest/**` y `packages/core/src/ai/**` quedan fuera.

## 5. Verificación

Entorno: `PATH=/home/airhon/.local/bin`, pnpm 9.15.9.

| Comando | Resultado |
|---|---|
| `pnpm --filter web typecheck` | OK |
| `pnpm --filter web lint` | OK |
| `pnpm depcruise` | OK, sin ciclos (el ciclo `better-auth` <-> `session` se resolvió con `lib/auth/types.ts`) |
| `pnpm --filter web test` (Playwright, nueve servidores) | OK, 123 pruebas (incluye las nuevas de autenticación, redacción, claves y aislamiento) |
| `pnpm typecheck` (raíz, 8 tareas) | OK |
| `pnpm lint` (raíz, 8 tareas) | OK |

## 6. Lo no verificado

- Ninguna instalación real. No se ha probado login con Better Auth en un navegador: el adaptador de base no existe en live.
- La prueba del 401 en live se hace con variables de entorno ficticias en un servidor de pruebas. No se ha comprobado contra Neon ni con sesiones reales.
- No hay prueba de un canal ajeno con conversación real en HTTP: Fundación no tiene conversaciones sembradas. El caso se prueba con el contenedor mock en proceso.
