# Plan: carga completa del historial de WhatsApp

Estado: **aprobado con decisiones** (sección 10). Pendiente solo de iniciar F0→F1. Sustituye a la versión mínima de solo texto entrante que ya está en el código (`historical: true`, ver sección 9).

## 1. Objetivo

Que, al vincular un número, el sistema muestre el historial **tan completo como lo muestra WhatsApp Web**:

- Mensajes **entrantes y salientes** (estos últimos enviados desde el teléfono u otros dispositivos).
- **Todos los tipos**: texto, imagen, video, audio y notas de voz, documentos, stickers, ubicación, contactos, encuestas, reacciones, respuestas citadas, mensajes editados y eliminados.
- **Medios descargados** y guardados en nuestro almacenamiento, no solo enlaces.
- Chats individuales y **grupos**, con nombre del remitente en cada mensaje.
- Carga **por cola**, reanudable, sin bloquear el uso normal del sistema, con progreso visible.

## 2. Qué es técnicamente posible (límites reales)

Antes de diseñar, hay que fijar expectativas con lo que WhatsApp permite a un cliente no oficial como Baileys:

| Fuente | Qué trae | Límite |
|---|---|---|
| Sincronización inicial (`messaging-history.set`, con `syncFullHistory: true`) | Chats, contactos y mensajes recientes que el teléfono envía al vincular | Lo que el teléfono decide enviar. WhatsApp Web recibe exactamente lo mismo, así que **no podemos superar a WhatsApp Web en profundidad**. |
| `fetchMessageHistory(count, oldestKey, oldestTs)` | Mensajes anteriores de un chat concreto, de a bloques | Requiere la clave del mensaje más antiguo conocido; los bloques son pequeños (decenas de mensajes) y hay que encadenar llamadas por chat. Respuesta asíncrona, por `messaging-history.set` tipo `ON_DEMAND`. |
| `downloadMediaMessage` | Bytes del medio, descifrados | Los medios antiguos pueden haber expirado en los servidores de WhatsApp. Si falla, `requestPlaceholderResend` (disponible en Baileys 6.17.16) pide al teléfono que reenvíe el medio. Si el teléfono ya no lo tiene, queda como "no disponible". |

**Conclusión:** la meta realista es "todo lo que WhatsApp Web muestra", que se logra combinando la sincronización inicial con la carga bajo demanda por chat. Lo que el teléfono no tenga no se puede recuperar; el sistema lo marcará como no disponible en lugar de inventarlo.

**Riesgo de cuenta:** WhatsApp no aprueba estas operaciones y puede limitar o bloquear el número si se hace un volumen anormal de peticiones. Por eso la cola debe tener límites de ritmo (sección 6).

## 3. Arquitectura propuesta

```
WhatsApp ──► Gateway (Baileys)
              │  1. recibe history sync / on-demand
              │  2. persiste en COLA local (SQLite en GATEWAY_DATA_DIR)
              │  3. worker con ritmo limitado: descarga medios, normaliza, envía
              ▼
         Core (HTTP firmado) ──► ingestHistoryBatch (idempotente por clave WhatsApp)
              │                     ├─ mensajes (todos los tipos, ambas direcciones)
              │                     └─ medios ──► Almacenamiento de blobs (puerto MediaStorage)
              ▼
         Web: lista de chats + progreso de carga por chat
```

### 3.1 Cola en el gateway (la pieza clave)

- **Persistencia**: tabla `history_queue` en SQLite local (sobrevive a reinicios). Un elemento por mensaje o por tarea de backfill de un chat.
- **Tipos de tarea**: `message` (mensaje normalizado listo para enviar), `media` (descargar y subir), `backfill_chat` (pedir más historial de un chat, con cursor `oldestKey`).
- **Checkpoints**: por chat se guarda el cursor del mensaje más antiguo alcanzado y si el chat está `completo`. Un corte de luz o reinicio reanuda desde ese cursor.
- **Idempotencia**: la clave es el id de mensaje de WhatsApp (`key.id` + `remoteJid` + `fromMe`). Reenviar es seguro.
- **Ritmo**: concurrencia configurable (p. ej. 1 chat a la vez, pausas entre bloques de `fetchMessageHistory`, máximo de descargas simultáneas). Valores por defecto conservadores; configurables por `GATEWAY_HISTORY_*`.
- **Pausa y reanudación**: el usuario puede pausar la carga desde la web; el gateway expone `GET/POST /history/status|control` en su servidor local.

### 3.2 Contrato (`packages/contracts`)

`InboundEventV1` solo admite entrantes con `url` de medio. Se propone un contrato nuevo y versionado:

- `HistoryEventV1` con `schemaVersion: 2`:
  - `direction: "inbound" | "outbound"`, `authorType` (`contact` | `device` para mensajes enviados desde el teléfono).
  - `occurredAt` original de WhatsApp; `providerMessageId` obligatorio.
  - `content` con todos los tipos de WhatsApp (ver 4), y `media` con `{ kind, mimeType, fileSize, sha256, blobKey | unavailableReason }`.
  - `quotedProviderMessageId`, `reactions`, `editedAt`, `deletedAt`, `senderDisplayName` (grupos).
  - `historical: true`.
- `InboundEventV1` se mantiene para tiempo real y sigue funcionando.

### 3.3 Núcleo (`packages/core`)

Cambios necesarios, todos con tests en `packages/core/test/`:

1. **Orden de mensajes.** Hoy `seq` crece al final de la conversación. Un mensaje histórico más antiguo recibiría un `seq` alto y aparecería al final. Opciones:
   - **(recomendada)** Mantener `seq` para el orden en tiempo real y ordenar el historial por `occurredAt` + `providerMessageId`, reasignando `seq` en un paso de reconstrucción por conversación al terminar la carga.
   - Alternativa: `seq` fraccionario. Descartada por complejidad y riesgo de colisiones.
2. **Salientes sin envío.** Un mensaje saliente histórico se guarda como `direction: "outbound"`, `status: "sent"`, sin pasar por la cola de envío ni el outbox.
3. **Sin efectos colaterales.** Igual que hoy con `historical`: no dispara IA, no suma no leídos, no mueve la bandeja.
4. **Deduplicación** por `(canal, providerMessageId)` para historial y tiempo real. Si llega el mismo mensaje por ambos caminos, se conserva uno.
5. **Ediciones y eliminaciones**: se aplican como actualización del mensaje existente, no como mensaje nuevo.
6. **Estado de importación** por conversación: `pending | importing | complete | partial`, para mostrar progreso.

### 3.4 Almacenamiento de medios: puerto `MediaStorage`

El almacenamiento se trata igual que la base de datos: un **puerto** definido en `packages/core` y adaptadores intercambiables. El núcleo nunca importa un proveedor concreto.

```ts
interface MediaStorage {
  /** Escribe bytes bajo una clave estable. Idempotente: misma clave + mismo contenido = no-op. */
  put(key: string, bytes: Uint8Array, meta: { mimeType: string }): Promise<void>;
  /** Lectura para servir al navegador o para migrar. */
  getUrl(key: string, ttlSeconds: number): Promise<string>;   // URL firmada o ruta local
  exists(key: string): Promise<boolean>;
  delete(key: string): Promise<void>;
}
```

Adaptadores previstos:

| Adaptador | Uso | Configuración |
|---|---|---|
| `fs` | Desarrollo local | Ninguna. Por defecto: `./data/media` |
| `s3` | Cloudflare R2, Backblaze B2, AWS S3, MinIO | `MEDIA_S3_ENDPOINT`, `MEDIA_S3_BUCKET`, claves |

- Se elige **R2 por API S3** para la nube: evita atarse a Vercel Blob (no es compatible con S3) y el mismo adaptador sirve para MinIO en local si algún día se quiere probar contra S3 real.
- **Claves de contenido**: `media/<organizationId>/<sha256>`. Son estables y deduplican archivos reenviados. Esto hace trivial la migración (sección 3.5).
- **Subida desde el gateway**: en la nube no se pueden enviar archivos grandes a través de una función serverless (límite de tamaño del cuerpo de la petición). El núcleo emite una **URL de subida firmada** (`createUpload(key)`) y el gateway sube directo al bucket. En local, el adaptador `fs` devuelve un endpoint propio del núcleo para la misma operación, de modo que el gateway usa un solo flujo.
- Las credenciales del bucket viven solo en el núcleo, nunca en el gateway.

### 3.5 Perfiles local y nube, y migración

La idea es un **único código** con dos perfiles de configuración. Cambiar de uno a otro son variables de entorno, sin tocar código.

| Componente | Local (por defecto, sin configuración) | Nube |
|---|---|---|
| Base de datos | `DB_DRIVER=pglite` (ya existe) | `DATABASE_URL` de Neon |
| Medios | `MEDIA_STORAGE=fs` | `MEDIA_STORAGE=s3` + credenciales de R2 |
| Cola del gateway | SQLite en `GATEWAY_DATA_DIR` | Igual (el gateway siempre corre cerca del WhatsApp del cliente) |
| Realtime | `REALTIME_MODE=sse` | `ably` (ya existe) |
| Jobs | Ejecución en proceso | Inngest |

**Estado de la intercambiabilidad hoy:**
- **Base de datos: ya intercambiable.** `packages/db` elige PGlite o Postgres por `DB_DRIVER` (obligatorio fuera de pruebas), y el código usa Drizzle. Hay que añadir una prueba que ejecute la suite de historial contra ambos drivers para no romper la portabilidad (diferencias de SQL entre PGlite y Neon).
- **Medios: no existen.** Hay que crear el puerto (3.4).
- **Realtime y jobs: ya tienen adaptadores** (`realtime-ably`, `sse`; Inngest y ejecución en proceso).

**Migración local → nube (una vez, idempotente):**
1. Volcar la base local a Neon: `pg_dump` del Postgres local, o un script que lea por repositorios y escriba en destino. Los ids son UUID estables, así que reejecutar no duplica.
2. Copiar medios: un script recorre la tabla de medios, lee cada clave del adaptador `fs` y la escribe en el `s3`, saltando las que ya existen (`exists`). Como las claves son por `sha256`, es seguro repetirlo.
3. Verificar: conteos de mensajes y de medios por conversación en ambos lados, y una muestra de descargas.
4. Cambiar las variables de entorno y desplegar. A partir de ahí, solo tiempo real.

**Importante para la nube:** la carga inicial de historial no puede ejecutarse dentro de una petición HTTP (Vercel corta a los pocos segundos). Debe ser un job de Inngest por lotes, o la cola del gateway que sube por lotes. El diseño de la sección 3.1 ya lo contempla; en local basta con ejecución en proceso.

## 4. Cobertura por tipo de contenido

| Tipo WhatsApp | Se guarda como | Medio en blob | Notas |
|---|---|---|---|
| Texto (`conversation`, `extendedTextMessage`) | `text` | No | Incluye enlaces y menciones |
| Imagen / video / GIF | `media` (`image`/`video`) | Sí | Miniatura opcional |
| Audio / nota de voz | `media` (`audio`) | Sí | Marcar `voiceNote` |
| Documento | `media` (`document`) | Sí | Conservar nombre de archivo |
| Sticker | `media` (`image`) | Sí | `sticker: true` |
| Ubicación / ubicación en vivo | `location` | No | |
| Contacto (vCard) | `contact` (nuevo) | No | |
| Encuesta | `poll` (nuevo) | No | Opciones y votos si están disponibles |
| Reacción | Metadato del mensaje | No | No es mensaje propio |
| Respuesta citada | Referencia `quotedProviderMessageId` | No | Si el citado no existe, guardar texto del citado |
| Editado / eliminado | Actualización del mensaje | No | Estado visible, como en WhatsApp Web |
| Llamadas, avisos de sistema | `system` (nuevo) | No | Opcional en fase 2 |
| Estados (Status) | Fuera de alcance | — | No forman parte de los chats |

**Tipos sin soporte completo** (p. ej. mensajes de vista única ya consumidos, o medios expirados sin reenvío): se guardan con `unavailableReason` para que la conversación no tenga huecos silenciosos.

## 5. Grupos y identidades

- Los chats de grupo requieren `groupMetadata` (nombre, participantes) y el nombre del remitente de cada mensaje entrante (`participant` del mensaje).
- **Identidades `@lid`**: en Baileys 6.x algunos contactos llegan con identificador `@lid` en vez de número. Hay que mapear `lid ↔ número` con `chats.phoneNumberShare` y los contactos de la sincronización; si no se resuelve, se guarda el `lid` y el nombre visible, y se vincula después cuando aparezca el número.
- Los contactos actuales deben fusionarse por número para no duplicar personas que ya existen en el sistema.

## 6. Ritmo, seguridad de la cuenta y tolerancia a fallos

- Límites por defecto: 1 chat en backfill a la vez; pausa aleatoria de 1–3 s entre bloques de `fetchMessageHistory`; máximo 3 descargas de medios simultáneas; ventana de descanso configurable.
- Detección de señales de límite (desconexiones repetidas, errores 4xx de WhatsApp): **pausa automática** de la cola y aviso en la web.
- Reintentos con backoff exponencial por elemento; tras N fallos, el elemento pasa a `dead` y queda visible para reintento manual.
- El Core responde con errores claros (`RATE_LIMITED`, `STORAGE_UNAVAILABLE`); el gateway reintenta sin perder el elemento.
- Métricas en logs: elementos pendientes, importados, fallidos, medios no disponibles, velocidad (mensajes/min).

## 7. Interfaz (apps/web)

- Pantalla de vinculación: después de escanear QR, panel "Importando historial" con progreso global y por chat.
- Botón **pausar / reanudar** la carga.
- Lista de conversaciones que muestra "historial parcial" si un chat no se completó.
- Visor de medios con URL firmada y estado "no disponible" cuando corresponda.

## 8. Fases de implementación

| Fase | Entregable | Criterio para pasar a la siguiente |
|---|---|---|
| **F0 · Decisiones** | Respuestas de la sección 10 | Aprobado por el usuario |
| **F1 · Núcleo y contrato** | `HistoryEventV1`, orden por `occurredAt`, salientes sin envío, dedupe por `providerMessageId`, tests | Tests de core y contracts en verde |
| **F2 · Cola en gateway** | SQLite, checkpoints, worker con ritmo, pausa/reanudar, endpoints de estado | Reinicio a mitad de carga reanuda sin duplicar (test) |
| **F3 · Texto completo** | Historial inicial de texto, entrante y saliente, grupos con remitente | Un chat de prueba coincide con WhatsApp Web en texto |
| **F4 · Medios** | Puerto `MediaStorage` + adaptadores `fs` y `s3` con la misma suite de pruebas; descarga, `sha256`, subida, `placeholderResend`, estados no disponible | Imagen, audio, video y documento abren en la web en local; la misma suite pasa contra `s3` |
| **F4b · Portabilidad** | Suite de historial corriendo en PGlite y en Postgres; script de migración local→nube | Migración de prueba a una base y bucket de nube de desarrollo, con conteos idénticos |
| **F5 · Backfill por chat** | `fetchMessageHistory` encadenado con cursores hasta agotar el historial | Un chat antiguo se completa sin intervención |
| **F6 · Interfaz** | Progreso, pausa, visor de medios | Flujo completo probado en navegador |
| **F7 · Endurecimiento** | Métricas, pruebas de carga con datos sintéticos, documentación en `docs/runbooks` | Runbook de vinculación y recuperación aprobado |

Cada fase se entrega con tests y se revisa antes de la siguiente. F1 y F2 son independientes y pueden desarrollarse en paralelo.

## 9. Estado actual y qué se reemplaza

Lo implementado hoy es la versión mínima: `historical: true` en `InboundEventV1`, sincronización inicial solo de texto entrante, sin cola ni medios. Esa versión **se conserva como punto de partida** de F3 y se migra a `HistoryEventV1`; no se mantiene una segunda ruta paralela a largo plazo.

## 10. Decisiones tomadas

| # | Tema | Decisión |
|---|---|---|
| 1 | Almacenamiento de medios | Puerto `MediaStorage` con adaptadores `fs` (local, por defecto) y `s3` (R2 en nube). Ver 3.4 |
| 2 | Alcance temporal | Todo el historial que WhatsApp entregue |
| 3 | Grupos | Incluidos desde la primera entrega |
| 4 | Ritmo | Carga lenta y una sola vez; después, solo tiempo real |
| 5 | Eliminados y vista única | Se guardan y se marcan como tales |
| 6 | Base de datos | Intercambiable por configuración (PGlite local, Postgres/Neon en nube) |
| 7 | Migración | Local → nube una vez, por script idempotente (3.5) |

## 11. Criterios de aceptación globales

- Un número con historial de al menos un año: los chats más recientes aparecen completos en menos de 10 minutos; el resto se completa en segundo plano con progreso visible.
- Ningún mensaje se duplica tras reinicios, reconexiones o reimportación.
- Mensajes entrantes y salientes aparecen en el orden de WhatsApp Web.
- Medios disponibles se abren; los no disponibles se muestran como tal, sin errores.
- Ninguna carga de historial dispara respuestas de IA ni envía mensajes al contacto.
- La carga se puede pausar y reanudar sin perder progreso.

## 12. Riesgos principales

| Riesgo | Mitigación |
|---|---|
| Bloqueo o limitación del número | Ritmo conservador, pausa automática, aviso al usuario |
| Medios expirados | `placeholderResend`, estado `unavailableReason` |
| Costo de almacenamiento | Límite temporal (decisión 2), `sha256` para deduplicar, compresión de miniaturas |
| Mensajes fuera de orden | Reconstrucción de `seq` por conversación al cerrar la carga |
| Identidades `@lid` | Mapeo con `phoneNumberShare`; vinculación diferida |
| Datos personales en blobs | Cifrado en reposo, URLs firmadas, acceso solo por sesión autenticada |
| Diferencias con WhatsApp Web | Lo que el teléfono no envía no se recupera; se documenta en la UI |

## 13. Revisión final del plan (versión de implementación)

### 13.1 Subida de medios: multipart firmado (estándar)

Estándar para archivos grandes con el API S3 (R2, S3, MinIO): **multipart upload** con URLs presignadas por parte.
1. `POST /api/gateway/media/plan` (núcleo): comprueba `sha256` → si ya existe, `alreadyStored: true` (deduplicación, cero bytes). Si no, crea `uploadId` y devuelve URLs firmadas por parte (partes de 8 MB, por encima de 16 MB; por debajo, una sola URL `PUT`).
2. El gateway sube cada parte **directamente al bucket**. Los bytes nunca pasan por Vercel; solo consumen peticiones de firma (cientos por archivo grande, no ancho de banda).
3. `POST /api/gateway/media/complete` con los `etag` de las partes → el núcleo cierra el multipart.
4. Reintentos por parte; si el archivo falla a mitad, se aborta el `uploadId` para no dejar partes huérfanas (lifecycle rule del bucket como red de seguridad).
5. En local (`fs`), el mismo flujo con `mode: "local"`: el PUT va a un endpoint del propio núcleo.

### 13.2 Control y seguridad del gateway

- El servidor local del gateway (`/api/gateway/*` del propio gateway) exige `GATEWAY_CONTROL_TOKEN` (Bearer, comparación en tiempo constante). Sin token configurado, solo escucha en `127.0.0.1`.
- Las llamadas gateway → núcleo ya van firmadas con HMAC (sin cambios).
- Las URLs de lectura de medios son firmadas, de vida corta (5 min), y solo se emiten tras comprobar la sesión y la pertenencia del mensaje a la organización.

### 13.3 Retención, borrado y coherencia

- Borrar un mensaje o una conversación no borra el objeto del bucket de inmediato: un barrido nocturno elimina objetos sin referencias (`mediaObjects` sin mensajes asociados) tras un periodo de gracia de 7 días.
- Un medio sin objeto en el bucket (subida fallida) queda en estado `missing` y el mensaje muestra `unavailableReason`.

### 13.4 Observabilidad

- Logs estructurados con `correlationId` por chat y por lote (ya existe el patrón de `correlation.ts`).
- `HistoryProgress` (contracts) alimenta la UI y `GET /api/gateway/history/status`.
- Métricas mínimas: mensajes/min, medios subidos, unavailable, dead letters.

### 13.5 Interfaz de usuario (requisito explícito)

- **Vinculación**: tras el QR, panel "Importando historial" con barra global, contador de chats y botón pausar/reanudar.
- **Lista de chats**: insignia "historial parcial" cuando el chat no está `complete`; los chats importados no aparecen como "no leídos".
- **Conversación**: indicador de carga de historial anterior; separador visual de fecha; mensajes salientes diferenciados de los entrantes; citas renderizadas con el texto del citado.
- **Medios**: imagen con visor a pantalla completa, audio/nota de voz con reproductor, video con controles, documento con nombre y tamaño y descarga; estado "No disponible en WhatsApp" con explicación cuando `unavailableReason` existe.
- **Accesibilidad**: textos alternativos en imágenes, controles con etiqueta, foco visible, contraste AA. Sin estilos inline ni colores hardcodeados (regla de `DIRECTOR.md`).

### 13.6 Cómo se verifica "excelencia"

- Cada fase con tests unitarios y de integración, typecheck, lint y build en verde.
- Prueba end-to-end local con un **simulador de Baileys** (el gateway recibe eventos sintéticos de history sync y de medios) que cubra: 2 chats, 500 mensajes mixtos, 50 medios, reinicio a mitad y reimportación.
- Revisión independiente por agente distinto al que implementó cada paquete, con checklist.

## 14. Decisiones de versión y deuda técnica (cierre de la integración)

| Componente | Versión | Decisión | Motivo |
|---|---|---|---|
| Next.js | 16.4.6 | Actualizado (parche de 16.4.4) | Corrige el aviso de vulnerabilidad de la versión instalada |
| React / React DOM | 19.3.1 | Sin cambios | Ya es la última estable |
| Tailwind / PostCSS | 4.3.5 | Actualizado | Último parche |
| Playwright | 1.65.1 | Actualizado | Último estable |
| Vitest | 5.1.2 | Actualizado | Último estable |
| ESLint / typescript-eslint / Turbo | 10.16 / 8.74 / 2.11.13 | Actualizados | Últimos estables |
| TypeScript | 5.9.3 | **Sin cambios (deuda)** | TypeScript 7 es un cambio de compilador sin beneficio para esta entrega; migrar requiere revisar toda la configuración de tsconfig y build |
| Baileys | 6.17.16 | **Sin cambios (deuda)** | Baileys 7 cambia la gestión de identidades `@lid` y el manejo del historial. Sin una cuenta real de WhatsApp no se puede validar; migrar sin esa prueba rompería la importación silenciosamente |

Se centralizan las versiones compartidas en el catálogo de `pnpm-workspace.yaml` (fuente única). Las deudas de la tabla se revisan en la siguiente iteración con una cuenta de prueba.
