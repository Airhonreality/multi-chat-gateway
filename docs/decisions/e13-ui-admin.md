# E13 · Administración de la instancia desde la UI

Fecha: 2026-11-06. Estado: **implementado y probado en local sobre Postgres 17 (docker-compose)**. Sin cuentas externas: el "probar" de los secretos usa un doble en las pruebas. Lo no verificado está en la sección 7.

## 1. Qué se construye

Alcance v2 (`e13-alcance.md`): mensajería e IA. Se administra desde la UI todo lo que la instancia necesita salvo las variables de nivel 0.

| Pieza | Ruta o módulo | Qué hace |
|---|---|---|
| Asistente | `apps/web/src/app/setup/` | Pasos 3 a 7 de `docs/06` §3.2: propietario, datos de la instancia, secretos de nivel 1 (omitibles), gateway (no disponible en esta ola), cierre. |
| Puerta del asistente | `setup/access.ts`, `setup/attempts.ts`, `setup/gate-server.ts` | Con `SETUP_TOKEN`, formulario del token; éxito = cookie firmada (HMAC con el propio token, 30 min, `SameSite=Strict`). Límite de 5 intentos por minuto. |
| Secretos de nivel 1 | `apps/web/src/lib/secrets/` | Catálogo, sondas "probar", alta/rotación con prueba previa, formulario compartido. |
| Canales | `apps/web/src/app/canales/` | Alta de WhatsApp Cloud API (número + 3 credenciales), estado, comprobación de salud, rotación con evento sin valor. Baileys como fila pendiente (ola 2). |
| IA | `apps/web/src/app/ajustes/ia/` | Clave del proveedor (secreto), proveedor, perfil de modelo, presupuesto diario. |
| Cifrado | `packages/db/src/secrets-crypto.ts` | AES-256-GCM, IV de 96 bits por registro, `key_version`, AAD = organización + nombre + versión, huella HMAC. Módulo puro: la clave entra por parámetro. |
| Puerto real | `packages/db/src/secrets-port.ts` (`DrizzleSecretsPort`) | Implementa `SecretsPort` (lectura, solo infraestructura) y `SecretsAdminPort` (`put`, `meta`, `revoke`). Sin valores en la salida. |
| Repositorio de instalación | `packages/db/src/instance-repo.ts` | `installation`, `app_settings`, propietario (transacción), canales, eventos de salud, perfiles de IA, auditoría. |

## 2. Decisiones

- **Estado de instalación.** Tabla singleton `installation`. El propietario se crea con `UPDATE ... WHERE status = 'pending'`: dos envíos simultáneos no crean dos propietarios. Con `owner_created`, los pasos siguientes; con `completed`, `/setup` responde 404 (también la acción).
- **Contexto del propietario en `app_settings`** (`owner.context`). Los pasos siguientes no dependen de leer `memberships`, que tiene RLS forzada.
- **Token fuera de la URL.** `docs/decisions/e12-setup.md` señalaba el token en `?token=` como riesgo. Ahora se envía una vez en un formulario POST y el servidor deja una cookie firmada. Cada acción vuelve a comprobarla.
- **Límite de intentos en proceso.** 5 por minuto por instancia de servidor. Con varias instancias de servidor el límite no es global: se documenta, no se resuelve aquí.
- **Secretos.** La huella es HMAC-SHA256 con la clave maestra, truncada a 8 hex; no el sufijo en claro (con valores cortos, el sufijo revelaría casi todo). `put` revoca el activo y crea el nuevo en la misma transacción; la auditoría registra `secret.created` o `secret.rotated` con nombre, versión y huella.
- **Una sola cuenta cloud-api por instancia.** Los nombres de secreto de `docs/06` §2.2 son únicos por organización. Una segunda cuenta requiere un identificador de canal en el nombre del secreto: decisión pendiente.
- **Sondas "probar".** Formato siempre. Remota (llamada mínima): Graph API (`/{phone_number_id}` o `/me`) y Anthropic (`/v1/models?limit=1`). App Secret y verify token solo tienen formato: Meta no ofrece una comprobación previa sin un evento real.
- **Doble de prueba.** `SECRET_PROBE_DOUBLE=1` sustituye la llamada remota por una respuesta fija. Se ignora con `NODE_ENV=production`. Solo lo usan las pruebas E2E.
- **Clave maestra inválida = no arranca en live.** `runtime.ts` parsea `ENCRYPTION_MASTER_KEY` (32 bytes) al construir el contenedor. El asistente, si la base o la clave fallan, muestra la comprobación de solo lectura sin detalles de conexión.
- **Perfiles de modelo.** Dos perfiles (equilibrado, económico) con los modelos de `DEFAULT_MODELS` de `packages/llm-provider`. Cada cambio de perfil añade una versión por rol en `ai_model_profiles`.
- **Pantallas de solo administrador.** `admin:manage`. Operador: 403 visible (mensaje), no se muestra ningún dato de canales ni de IA.

## 3. Lo que escribe cada paso (sin valores)

| Acción | Tablas | Auditoría |
|---|---|---|
| Propietario | `installation`, `user`, `account`, `organizations`, `memberships`, `app_settings` | `setup.owner_created` |
| Datos de la instancia | `organizations` (nombre de agencia, zona), `app_settings` `instance` | `instance.updated` |
| Secreto | `secrets` (cifrado) | `secret.created` / `secret.rotated` |
| Alta de canal | `channels`, `secrets` ×3, `channel_health_events` | `channel.created`, `channel.credentials_set` |
| Rotación | `secrets`, `channel_health_events` | `channel.credential_rotated` / `channel.credential_rejected` |
| Salud | `channels.status`, `channel_health_events` | `channel.health_check` |
| Ajustes de IA | `app_settings` `ai`, `ai_model_profiles` | `ai.profile_changed` |
| Cierre | `installation` | `setup.completed` |

## 4. Límites conocidos

- Los valores de los secretos viajan una vez desde el formulario hasta el servidor. No hay reveal en la UI (no se previó).
- **El webhook y el envío de Cloud API siguen leyendo `WHATSAPP_*` de variables de entorno**, no de la tabla `secrets`. Conectarlos es un cambio en `apps/web/src/app/api/webhooks/**` y en el adaptador, fuera de esta ola. Hasta entonces, la instancia no envía ni recibe WhatsApp solo con lo guardado desde la UI.
- El presupuesto diario se guarda, pero el núcleo sigue leyendo `AI_BUDGET_USD_DAILY` (`/admin/health` lo muestra como no configurado). Conectarlo es un cambio en `packages/core` fuera del alcance.
- La clave de DeepSeek no tiene adaptador: aparece deshabilitada.
- El gateway (paso 6) no existe: se muestra como no disponible en esta versión.

## 5. Pruebas

| Prueba | Archivo | Qué cubre |
|---|---|---|
| Cifrado (unidad) | `packages/db/test/secrets.test.ts` | Ida y vuelta, IV aleatorio, huella, AAD (otra organización o nombre), texto alterado, clave distinta, longitud de clave. |
| Puerto y repositorio (PGlite, todas las migraciones) | `packages/db/test/secrets.test.ts` | Alta, lectura, rotación, revocación, aislamiento entre organizaciones, fila sin valor en claro, auditoría sin valores, propietario único, transiciones de instalación. |
| Acceso y puerta | `apps/web/tests/e2e/setup-instance.spec.ts` | Modos de acceso, cookie firmada y caducidad, límite de 5 intentos por minuto. |
| Sondas (sin red) | `apps/web/tests/e2e/secrets-probes.spec.ts` | Llamadas al proveedor (doble de `fetch`), interpretación de 200/401/403/500/red, mensajes sin valor, doble solo fuera de producción. |
| Asistente, canales e IA (E2E, Postgres) | `apps/web/tests/e2e/setup-wizard.spec.ts` | Instalación completa desde cero, 404 tras cerrar, límite de token, alta de canal, rotación, salud, ajustes de IA, operador denegado. Comprueba que ningún valor aparece en el HTML ni en las tablas `secrets`, `audit_log` y `channel_health_events`. |

No se ha probado la redacción de logs del servidor de desarrollo: los logs de la aplicación no contienen valores porque ningún punto de este código los pasa al logger, pero no hay una prueba que lo verifique sobre la salida real.

## 6. Verificación

Ver el informe de cierre de la ola (commit en `master`).

## 7. No verificado

- **Proveedores reales.** Ninguna llamada a Meta ni a Anthropic. Las formas de petición y de respuesta siguen la documentación conocida, no una prueba contra el servicio.
- **Meta real.** Sin número de prueba, sin App Secret real, sin webhook público. La firma de webhooks no se comprueba aquí.
- **Neon.** La instalación se probó sobre Postgres 17 local. Neon no está verificado.
- **Límite de intentos entre instancias.** Solo por proceso.
- **Rotación de la clave maestra.** Lo cubre otra línea de trabajo (`scripts/rotate-master-key.ts`); esta ola no la modifica.
