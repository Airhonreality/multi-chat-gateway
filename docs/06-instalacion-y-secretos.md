# 06 — Instalación, configuración y secretos

## 1. Modelo de despliegue

El repositorio es **open source**. Cada cliente (o agencia) despliega su **propia instancia**:

| Componente | Quién lo provee | Dónde corre |
|---|---|---|
| Aplicación web y API (`apps/web`) | El cliente, desde su fork | Vercel de su cuenta |
| Base de datos (Postgres) | El cliente | Neon de su cuenta |
| Jobs (Inngest) | El cliente | Cuenta de Inngest del cliente |
| Realtime (Ably) | El cliente | Cuenta de Ably del cliente |
| Gateway WhatsApp no oficial (`apps/gateway-baileys`, opcional) | El cliente | Máquina local o VPS del cliente, solo si se activa Baileys |
| Canales (WABA, Instagram) | El cliente | Cuentas de Meta del cliente |

No existe servicio central ni base compartida. El upstream publica código, migraciones y esta documentación. Cada instancia es independiente: si el upstream tiene un error de seguridad, cada cliente aplica el parche en su fork.

**Consecuencia para el diseño:** `organization_id` se conserva en todas las tablas por si una instancia gestiona varias marcas, pero la separación entre clientes ya no depende de la base de datos. RLS queda como defensa en profundidad dentro de la instancia.

### 1.0 Instalación (un solo paso, sin comandos para el usuario)

`scripts/launcher/instalar.sh` es el único instalador. Se ejecuta con doble clic o con `bash scripts/launcher/instalar.sh`. Es seguro repetirlo.

1. Comprueba lo esencial: Node.js 22 o superior, pnpm, `curl`, `openssl`, `flock` y `setsid`. Si falta algo, lo dice en un mensaje (y en un aviso de escritorio si no hay terminal). No instala Node ni pnpm por su cuenta.
2. Prepara la app con `multichatgateway.sh --preparar`: genera las claves que falten (sin mostrarlas), instala dependencias si faltan y aplica las migraciones a la base local.
3. Crea el acceso directo del menú de aplicaciones y del escritorio (`install-desktop.sh`). El acceso directo **no abre terminal**; los mensajes van al log.
4. Registra el gateway de WhatsApp como **servicio de usuario** de systemd (`install-gateway-service.sh`, unidad `multichatgateway-gateway.service`). Arranca al iniciar sesión (sin `linger`: si no hay sesión, no arranca). Sin systemd de usuario, avisa y deja el gateway como pendiente.

El servicio no recibe código ni secretos por la línea de comandos. Lee su configuración de `apps/gateway-baileys/data/` (`gateway.json`, cifrado, que deja el emparejamiento desde la app). Mientras no haya emparejamiento, la unidad no arranca (condición `ConditionPathExists`) y no es un fallo. Al emparejar, la app debe arrancar la unidad con `systemctl --user start multichatgateway-gateway.service`. Los registros del gateway están en `journalctl --user -u multichatgateway-gateway`.

**Desinstalación:** `bash scripts/launcher/instalar.sh --desinstalar` quita el servicio y los accesos directos y conserva los datos. Para borrar también la base local y la sesión de WhatsApp: `--desinstalar --borrar-datos`. Pide escribir `BORRAR` en una terminal; sin terminal no borra nada. Las claves de `apps/web/.env.local` no se borran nunca.

**Simulacro:** `instalar.sh --dry-run` muestra lo que haría sin cambiar nada.

**Pruebas:** `bash scripts/launcher/pruebas-instalador.sh` ejecuta el instalador en un directorio temporal con stubs de `pnpm`, `systemctl` y `tsx`. No toca el systemd real. Variables de prueba: `MCG_INSTALL_PREFIX` (carpeta base en lugar de `$HOME`), `MCG_SYSTEMCTL` (binario de systemctl) y `MCG_NO_NOTIFY=1`.

**Pendiente (no implementado, sin verificar):**
- macOS: LaunchAgent. El instalador avisa y no registra el gateway como servicio.
- Android/Termux: Termux:Boot. El instalador avisa; el gateway no arranca solo.

### 1.1 Arranque local (doble clic, puerto 50298)

Para usar la app en el propio equipo sin terminal ni Docker. Puerto propio **50298** (no el 3000 de Next).

- **Lanzador:** `scripts/launcher/multichatgateway.sh`. Acceso directo: `scripts/launcher/install-desktop.sh` (lo llama `instalar.sh`; menú de aplicaciones y escritorio, sin terminal).
- **Primera vez:** el lanzador solo prepara lo técnico: genera las claves que falten en `apps/web/.env.local` (sin mostrarlas), instala dependencias si faltan y aplica las migraciones a la base PGlite de `~/.local/share/multichatgateway/pglite/` (o `$XDG_DATA_HOME/multichatgateway/pglite/`). No pide ningún dato en la terminal. Después arranca la app y abre `http://localhost:50298/`.
- **Primer uso en el navegador:** mientras la base no tenga ninguna organización, `/` y `/acceso` llevan a `/registro`. Ahí se rellenan el nombre de la organización, tu nombre, el correo y la contraseña (mínimo 12 caracteres). Al crearla se entra con esa cuenta y se llega a `/canales` para enlazar los canales.
- **Cierre del primer uso:** cuando ya existe una organización, `/registro` no crea otra: redirige a `/acceso` con el aviso "Ya hay una organización en este equipo. Entra con tu correo.", y la API responde 409 sin escribir nada. No hay invitaciones todavía, así que los demás usuarios no se pueden dar de alta desde la app.
- **Siguientes veces:** no pide nada; si la app ya responde en el puerto, solo abre el navegador.
- **Parada:** Ctrl+C cierra la app y deja WhatsApp conectado. `scripts/launcher/multichatgateway.sh --stop` para también el gateway (lo arranque la app o el servicio) y marca la parada manual.
- **Log:** `~/.local/state/multichatgateway/app.log`.
- **Driver:** el lanzador fuerza `DB_DRIVER=pglite`. Para `pnpm dev` (Postgres de Docker, `pnpm db:up`) se mantiene `DB_DRIVER=postgres` en `apps/web/.env.local`.
- Un `next dev` ya abierto en `apps/web` impide arrancar otro: páralo antes.

### 1.2 Máquina nueva, paso a paso (Linux con systemd de usuario)

Lista para hacerla sin contexto previo. Cada paso dice qué esperar y qué hacer si falla.

1. **Prerrequisitos** (el instalador no los instala):
   - Node.js 22 o superior (`node -v`).
   - pnpm (`pnpm -v`). Con Node instalado: `corepack enable` o `npm i -g pnpm`.
   - `curl`, `openssl`, `flock` y `setsid` (paquetes de util-linux y del sistema).
2. **Clonar el repositorio** en la rama `master`: `git clone <url> multi_chat_gateway && cd multi_chat_gateway`.
3. **Instalar dependencias:** `pnpm install`.
4. **Instalar el lanzador y el acceso directo:** `bash scripts/launcher/instalar.sh`. Es seguro repetirlo. Si KDE o GNOME piden confirmar el icono la primera vez, elige "Ejecutar" o "Confiar".
   - Previsualizar sin cambios: `bash scripts/launcher/instalar.sh --dry-run`.
   - Si no hay systemd de usuario, el instalador avisa y deja el gateway pendiente; la app sigue funcionando.
5. **Primer arranque:** doble clic en "MultiChat Gateway" (o `bash scripts/launcher/multichatgateway.sh`). Crea las claves que falten en `apps/web/.env.local` y una base PGlite nueva en `~/.local/share/multichatgateway/pglite/`. Las claves nuevas **no son las de otra instalación**: no copies un `.env.local` ajeno.
6. **Crear la organización** en `/registro` (solo la primera vez en el equipo).
7. **Conectar WhatsApp:** en Canales, escanea el QR con el teléfono. La sincronización empieza sola; no hace falta ningún comando.
8. **Comprobar que avanza:**
   - En la app: el historial de la tarjeta de WhatsApp (sección "Historial de mensajes") muestra los chats importados.
   - En el log: `tail -f ~/.local/state/multichatgateway/app.log` y, para el gateway, `~/.local/state/multichatgateway/gateway.log` si existe. Si ves `history.progress_post_failed` en bucle, la web no está respondiendo.

**Qué no hace la instalación (a propósito):** no instala Node ni pnpm, no copia sesiones ni bases de otra máquina y no conecta WhatsApp sin el QR. Tampoco hay instalador para macOS ni Windows (ver "Pendiente" arriba).

---

## 2. Niveles de configuración

Hay tres niveles. Cada uno tiene un mecanismo distinto porque resuelven problemas distintos.

| Nivel | Qué contiene | Dónde vive | Cambia sin redeploy | Motivo |
|---|---|---|---|---|
| **0 · Arranque** | Lo que la app necesita para poder leer su propia configuración | Variables de entorno de Vercel | No | Chicken-and-egg: la app no puede leer la base sin la URL de la base |
| **1 · Operación** | Credenciales de canales, IA, fuentes, Ably y gateway | Tabla `secrets`, cifrada, gestionada desde la UI | Sí | El cliente las rota sin tocar el despliegue |
| **2 · Opcionales** | Observabilidad y ajustes no sensibles | Variables de entorno, o `app_settings` si se quieren editar desde la UI | Depende | La app funciona sin ellos |

### 2.1 Nivel 0 (variables de entorno obligatorias)

| Variable | Descripción | Cómo se genera |
|---|---|---|
| `DATABASE_URL` | Conexión a Neon (idealmente la integración Neon de Vercel la inyecta) | Neon |
| `ENCRYPTION_MASTER_KEY` | Clave AES-256 de 32 bytes en base64. **Raíz de confianza de todos los secretos de nivel 1** | `pnpm setup:keys` |
| `AUTH_SECRET` | Firma de sesiones (Better Auth) | `openssl rand -base64 32` |
| `APP_URL` | URL pública de la instancia | Vercel |
| `INNGEST_SIGNING_KEY`, `INNGEST_EVENT_KEY` | Claves del SDK de Inngest; las lee el SDK al arrancar | Integración Inngest de Vercel, o panel de Inngest |
| `SETUP_TOKEN` | Token temporal para el asistente `/setup`. Se elimina después de la instalación | `openssl rand -hex 32` |

`env.ts` valida estas variables con Zod al arrancar. Si falta alguna o no tiene el formato correcto, la aplicación no arranca y muestra qué falta.

### 2.2 Nivel 1 (tabla `secrets`, gestionada desde la UI)

| Nombre lógico | Propósito | Validación al guardar |
|---|---|---|
| `channel.cloud_api.access_token` | Token de WhatsApp Cloud API | Llamada de prueba a Graph API |
| `channel.cloud_api.app_secret` | Firma de webhooks de Meta | Verifica firma de un evento de prueba |
| `channel.instagram.access_token` | Token de Instagram Graph | Llamada de prueba |
| `channel.instagram.app_secret` | Firma de webhooks de Instagram | Igual que el anterior |
| `source.postgres.url` | Base externa de catálogo (solo lectura) | Conexión y verificación de que el rol no tiene permisos de escritura |
| `source.rest.credentials` | Credenciales de APIs externas | Llamada de prueba |
| `ai.<proveedor>.api_key` | Claves de LLM (Anthropic, DeepSeek, etc.) | Llamada mínima |
| `ably.api_key` | Clave del servidor de Ably (solo se usa para emitir tokens con capacidades limitadas) | Llamada de prueba |
| `gateway.<id>.shared_secret` | Secreto HMAC entre el Core y cada gateway | Generado por la UI, mostrado una sola vez |

### 2.3 Nivel 2 (opcionales)

`SENTRY_DSN`, `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, `LANGFUSE_BASE_URL`, `LOG_LEVEL`.

`AI_BUDGET_USD_DAILY` (importe en USD, p. ej. `5`) es el **valor por defecto** del límite diario de IA. El valor operativo es el que se guarda en `/ajustes/ia`. La variable solo se usa si no hay presupuesto guardado; sin ella, el valor por defecto es 5 USD. Si está definida, debe ser un importe mayor que 0 (si no, la instancia no arranca).

### 2.5 Transcripción de notas de voz (opcional, whisperx)

Las notas de voz (historial y tiempo real) se transcriben en segundo plano con whisperx, en local y por CPU. Está **desactivada por defecto**. Las variables se leen al arrancar la web: cualquier cambio exige reiniciarla.

| Variable | Descripción | Por defecto |
|---|---|---|
| `VOICE_TRANSCRIPTION` | Motor. Con `whisperx` se activa. Sin definir, queda desactivada y el log lo dice (`transcription.disabled`) | desactivada |
| `WHISPERX_PYTHON` | Intérprete del entorno del CLI (`.venv/bin/python`) | `~/Agentic_Toolbox/whisperx_transcriber/.venv/bin/python` |
| `WHISPERX_CLI` | Ruta a `whisperx_transcriber_cli.py` | `~/Agentic_Toolbox/whisperx_transcriber/whisperx_transcriber_cli.py` |
| `WHISPERX_BIN` | Binario whisperx, si no está en el PATH del proceso web | `~/.local/bin/whisperx` si existe; si no, el PATH |
| `WHISPERX_MODEL` | Modelo de Whisper (`tiny`, `base`, `small`, `medium`, …) | `small` |
| `WHISPERX_LANGUAGE` | Idioma de la transcripción | `es` |
| `WHISPERX_TIMEOUT_MS` | Tiempo máximo por nota, en milisegundos | `600000` |
| `VOICE_TRANSCRIPTION_INTERVAL_MS` | Espera entre pasadas cuando no hay notas pendientes | `60000` |

Con la instalación por defecto basta `VOICE_TRANSCRIPTION=whisperx` en `apps/web/.env.local`. Las rutas solo hacen falta si el CLI está en otro sitio. Si una ruta no existe, la transcripción queda desactivada y el log nombra la variable que falta; la app arranca igual.

- **Requisitos:** `ffmpeg` en el PATH (whisperx decodifica el audio con él) y el CLI con su entorno `.venv` creado.
- **Primera nota:** descarga el modelo (`small`, del orden de 500 MB) desde Hugging Face. El CLI se ejecuta con `--keep-cache`, así que el modelo queda en `~/.cache/whisperx_transcriber` y no se vuelve a descargar.
- **Estado de cada nota:** `messages.content.media.transcription` con `status` `pendiente`, `transcrita` o `fallida`, más `attempts` y `lastError`. Un fallo cuenta como intento: se reintenta a 1, 5 y 30 minutos; tras el último pasa a `fallida`. `lastError` lleva el motivo real (código y mensaje), sin rutas del servidor.
- **Sin audio:** una nota cuyo audio no está en el almacén de medios se reintenta y termina en `fallida` con el motivo; no bloquea a las demás.

### 2.4 WhatsApp Cloud API y presupuesto de IA (ola 1)

Lo de nivel 1 de WhatsApp y de presupuesto se configura desde la UI. El entorno no contiene ningún secreto de WhatsApp.

| Qué | De dónde se lee | Si falta |
|---|---|---|
| App Secret (`channel.cloud_api.app_secret`) | Tabla `secrets`, descifrada por `SecretsPort`, caché de 30 s por proceso | El webhook responde **503** con un mensaje que indica `/canales` |
| Verify token (`channel.cloud_api.verify_token`) | Igual | 503 (GET de suscripción también) |
| Token de envío (`channel.cloud_api.access_token`) | Tabla `secrets`, en cada envío, vía `accessTokenFromSecrets` (adaptador `CloudApiChannel`) | El adaptador responde error transitorio sin llamar a Meta. El cableado del envío en live está pendiente (ver `e13-cierre-ui.md`) |
| Canal `cloud-api` (id y phone_number_id) | Tabla `channels` del propietario | 503 |
| Presupuesto diario de IA | `app_settings`, clave `ai`, campo `dailyBudgetUsd` (`/ajustes/ia`), inyectado al núcleo en cada ejecución | Usa `AI_BUDGET_USD_DAILY` y, si tampoco existe, 5 USD |

Un secreto rotado en `/canales` puede tardar hasta 30 s en aplicarse en el webhook. Los eventos que lleguen antes se verifican con el valor anterior.

---

## 3. Asistente de instalación (`/setup`) (heredado)

El primer uso ya no pasa por `/setup`: la primera organización y su usuario se crean en `/registro` (ver 1.1). `/setup` se conserva por compatibilidad con instalaciones anteriores y para la comprobación de nivel 0 de solo lectura; el lanzador no lo necesita ni pide `SETUP_TOKEN`.

### 3.1 Estado de instalación

Tabla singleton `installation` (ver `02-datos.md`):

```
installation(id = 1, status ∈ {'pending','owner_created','completed'}, completed_at, version)
```

`pending` significa que todavía no hay ninguna organización: es la condición del primer uso (`/registro`). `owner_created` es una instalación a medias de versiones anteriores. Mientras `status ≠ 'completed'`, las rutas `/setup/*` están activas. Al completar, todas responden 404 y `SETUP_TOKEN` deja de aceptarse aunque siga definido.

### 3.2 Pasos

1. **Verificación de nivel 0.** La pantalla comprueba: conexión a la base, que las migraciones estén aplicadas, que la clave maestra tenga 32 bytes, que `APP_URL` sea HTTPS. Muestra qué falla y cómo corregirlo.
2. **Autenticación del instalador.** Pide `SETUP_TOKEN`. Comparación en tiempo constante. Limita a 5 intentos por minuto.
3. **Creación del propietario.** Email y contraseña (o enlace mágico). Rol `owner`. Estado → `owner_created`.
4. **Datos de la instancia.** Nombre, zona horaria, idioma, nombre de la agencia.
5. **Secretos de nivel 1.** Formularios por canal y proveedor de IA. Cada uno con botón "probar" antes de guardar. Se pueden omitir y añadir después.
6. **Gateway.** Si el cliente usa WhatsApp no oficial: la UI genera `gateway.<id>.shared_secret` y lo muestra **una vez**, con instrucciones para pegarlo en el gateway. Después solo se ve la huella.
7. **Cierre.** Estado → `completed`. Se muestra un recordatorio para eliminar `SETUP_TOKEN` de Vercel (la aplicación ya no lo usa, pero es buena práctica retirarlo).

### 3.3 Por qué el asistente no escribe variables de Vercel

Las variables de nivel 0 se pegan en Vercel por el instalador. Una opción avanzada puede automatizarlo con la API de Vercel usando un token que el usuario pega una sola vez y que se descarta al terminar. Está deshabilitada por defecto porque ese token tendría permisos de escritura sobre la configuración de despliegue.

---

## 4. Gestión de secretos de nivel 1

### 4.1 Almacenamiento

Tabla `secrets` (ver `02-datos.md`, sección 2). Cada valor se cifra con AES-256-GCM:

- IV aleatorio de 96 bits por registro.
- `key_version` indica con qué versión de la clave maestra se cifró.
- `fingerprint`: últimos 4 caracteres en claro o un HMAC truncado, para mostrar en la UI sin revelar el valor.

### 4.2 Ciclo de vida

| Operación | Flujo |
|---|---|
| **Alta** | Formulario → validación Zod → prueba contra el proveedor → cifrado → inserción → evento en `audit_log` (sin valor) |
| **Lectura** | Solo el código de infraestructura, a través de `SecretsPort`. Nunca se devuelve a la UI ni se registra en logs |
| **Rotación** | Alta de una versión nueva → la anterior se marca `revoked_at`. Periodo de gracia opcional para no cortar mensajes en vuelo |
| **Revocación** | Marca `revoked_at`; el adaptador deja de usarlo y el canal pasa a `disconnected` |
| **Reveal** | Solo para el secreto del gateway, una vez, con confirmación y registro en auditoría |

### 4.3 Clave maestra

- **Pérdida de la clave maestra significa pérdida de todos los secretos de nivel 1.** El cliente debe guardarla en un gestor de contraseñas. El asistente lo recuerda al generarla.
- **Rotación:** procedimiento explícito, con tres pasos (`scripts/rotate-master-key.ts`, E13). No se ejecuta desde la UI con un clic.
  1. Generar la clave nueva en un fichero **fuera del repositorio** (modo 0600). No se imprime:
     `pnpm secrets:rotate-master generate --out ~/clave-nueva.txt`
  2. Re-cifrar con la clave actual en `ENCRYPTION_MASTER_KEY` (y su versión en `ENCRYPTION_MASTER_KEY_VERSION`, por defecto 1). Primero, simulación:
     `DATABASE_URL=… ENCRYPTION_MASTER_KEY=… pnpm secrets:rotate-master run --new-key-file ~/clave-nueva.txt --dry-run`
     Después, la rotación real (lotes de 100 por defecto, reanudable: volver a ejecutarlo procesa solo lo pendiente):
     `DATABASE_URL=… ENCRYPTION_MASTER_KEY=… pnpm secrets:rotate-master run --new-key-file ~/clave-nueva.txt`
     El script verifica que todas las filas descifran con la clave nueva. Si la verificación no pasa, no pide nada más.
  3. Solo después de una verificación correcta: poner `ENCRYPTION_MASTER_KEY` y `ENCRYPTION_MASTER_KEY_VERSION` (= la versión nueva, que el script indica) en Vercel, desplegar, comprobar `/admin/health`, guardar la clave nueva en el gestor de contraseñas, borrar el fichero local y retirar la clave anterior. El script pide escribir `RETIRAR` al final si hay terminal. No borra nada por su cuenta.
  Requisitos: `DATABASE_URL` de un rol con BYPASSRLS o superusuario (la tabla `secrets` tiene RLS forzada; sin ello vería cero filas). No cambiar `ENCRYPTION_MASTER_KEY` antes de terminar: las filas que quedan con la versión anterior no se descifrarían.
- No se almacena la clave maestra en la base de datos, ni cifrada ni en claro.

### 4.4 Redacción

- Pino: `redact` con las rutas de los campos sensibles (`authorization`, `*.token`, `*.secret`, `*.password`, `*.apiKey`, `*.ciphertext`).
- Sentry: `beforeSend` elimina cabeceras y cuerpos de petición que coincidan con patrones de secretos.
- Langfuse: los prompts no incluyen secretos, y los validadores lo comprueban antes de registrar una traza.

---

## 5. Gateway de WhatsApp no oficial (opcional, local o VPS)

El canal principal es WhatsApp Cloud API (ADR-016), que no requiere ningún gateway. Esta sección aplica solo si una instancia activa el adaptador Baileys para un caso concreto.

### 5.1 Dónde puede correr

- **Máquina local del cliente** (PC, mini-PC, equipo que siempre esté encendido). Requiere: suspensión y apagado de pantalla desactivados, inicio automático (systemd, launchd o programador de tareas), conexión estable y, si es posible, un SAI (UPS).
- **VPS** (cualquier proveedor con Linux). Más estable que una máquina doméstica; la configuración es la misma.

El mismo código y la misma configuración funcionan en ambos casos. La diferencia es la fiabilidad del host, no la arquitectura.

### 5.2 Configuración local del gateway

Variables de entorno del gateway (no de Vercel):

| Variable | Descripción |
|---|---|
| `APP_URL` | URL de la instancia del cliente |
| `GATEWAY_ID` | Identificador del gateway (UUID generado por la UI) |
| `GATEWAY_SHARED_SECRET` | Copiado una vez desde la UI |
| `GATEWAY_ENCRYPTION_KEY` | Clave propia para cifrar la sesión de WhatsApp en disco. **Distinta** de la clave maestra del Core |
| `LOG_LEVEL` | Opcional |

La sesión de WhatsApp se guarda cifrada en el disco del gateway. Si se pierde el archivo de sesión, hay que volver a vincular el dispositivo escaneando el QR.

### 5.3 Comunicación

- **Gateway → Core (eventos entrantes):** HTTPS `POST` a `APP_URL/api/webhooks/baileys-gateway/...`, firmado con HMAC. Es saliente desde el gateway, así que no requiere abrir puertos en casa.
- **Core → Gateway (comandos de envío):** canal de Ably `gateway:{channelId}`. El gateway se suscribe con un token emitido por el Core que solo permite suscribirse a ese canal y publicar acks en él. No hay puertos entrantes en la red del cliente.
- **Respaldo:** si Ably no está disponible, el gateway consulta `GET /api/gateway/commands` cada pocos segundos. Mismo contrato, más latencia.
- **Latidos:** el gateway publica su estado cada 30 s. Si no hay latido durante 2 minutos, el canal pasa a `degraded` y la UI lo muestra.

### 5.4 Limitaciones que el cliente debe conocer

- Los mensajes siguen en WhatsApp, en el teléfono del titular. Lo que puede faltar es que el sistema los procese: mientras el gateway está apagado, esos mensajes no entran a la bandeja ni activan la IA. El sistema marca el hueco en la conversación, pero no garantiza recuperar el contenido.
- Los envíos pendientes se conservan en el outbox y se reanudan al volver el gateway. Los que ya tenían resultado desconocido siguen la regla de no reenvío automático (ver `03-mensajeria.md`).
- El uso de un canal no oficial puede llevar a restricciones de la cuenta de WhatsApp. Se recomienda un número dedicado.

### 5.5 Token de la ruta del QR (`qr-token`)

`GET /api/gateway/qr` entrega el QR de vinculación de WhatsApp, que equivale a una credencial de vinculación. Por eso exige `Authorization: Bearer <token>`. Sin cabecera, o con otro valor, responde `401` y no entrega nada. Si el gateway no tiene token (no pudo escribirlo), responde `503`.

- **Quién lo genera:** el gateway, en cada arranque (256 bits aleatorios). No se imprime ni se registra en los logs.
- **Dónde está:** `qr-token` dentro de la carpeta de datos del gateway (`GATEWAY_DATA_DIR`; por defecto `apps/gateway-baileys/data`), con permisos `0600`.
- **Quién lo lee:** la web, de esa misma carpeta. Usa `MCG_GATEWAY_DATA_DIR` si está definida y, si no, `apps/gateway-baileys/data` del repo (`MCG_REPO_DIR`). No hay variable nueva que configurar.
- **Sin fichero o con permisos más abiertos que `0600`:** la web no pregunta al gateway y usa el último QR guardado en la base, con la misma caducidad de siempre.
- **Rotación:** el token cambia en cada arranque del gateway. La web lee el fichero en cada consulta, así que no necesita reiniciarse para seguir al gateway nuevo.
- **Gateway en otro equipo** (`MCG_GATEWAY_URL` apuntando a otra máquina): la web no puede leer ese fichero, así que no obtiene el QR en vivo y usa el respaldo de la base. El QR en vivo a un gateway remoto no está implementado.
- **Alcance:** el token protege frente a peticiones sin el secreto y frente a otros usuarios del sistema. No protege frente a un proceso que corra con el mismo usuario, que puede leer el fichero.

---

## 6. Reglas del repositorio

- **Cero secretos en el repositorio.** `.env.example` documenta nombres y formatos, sin valores. `.env*.local` en `.gitignore`.
- **Detección de secretos:** `gitleaks` en hook de pre-commit y en CI, con reglas propias para los patrones del proyecto.
- **Pruebas sin secretos reales.** Los fixtures de canales están anonimizados. Las pruebas de integración usan rama de Neon o Testcontainers.
- **Contribuciones externas:** el pipeline de CI no expone secretos a ramas de pull requests de forks.

---

## 7. Actualización de una instancia

1. Sincronizar el fork con el upstream (`git fetch upstream && git merge upstream/main`).
2. Crear una rama de Neon como copia de seguridad antes de desplegar.
3. El despliegue ejecuta `pnpm db:migrate` como paso de build. Las migraciones son hacia adelante; las destructivas se hacen en dos versiones (primero dejar de usar la columna, después eliminarla).
4. Si la versión cambia el formato de un secreto, la migración lo re-cifra o lo marca para reingreso, y lo indica en el registro de cambios.
5. Verificación post-despliegue: pantalla de salud (`/admin/health`) con estado de base, canales, gateway, jobs y realtime.

---

## 8. Lista de instalación (cliente)

1. Fork del repositorio y conexión con Vercel.
2. Crear o vincular la base de datos en Neon.
3. Generar `ENCRYPTION_MASTER_KEY` y `AUTH_SECRET` con los comandos del `README`.
4. Guardar la clave maestra en un gestor de contraseñas.
5. Cargar las variables de nivel 0 en Vercel como sensibles.
6. Desplegar. Confirmar que las migraciones terminaron.
7. Abrir la app: en el primer uso, `/registro` crea la organización y el primer usuario.
8. Si usa WhatsApp no oficial: instalar el gateway en su máquina o VPS, pegar `GATEWAY_SHARED_SECRET` y escanear el QR.
9. Retirar `SETUP_TOKEN` de Vercel si se había creado (la app ya no lo necesita).
10. Comprobar `/admin/health`.
