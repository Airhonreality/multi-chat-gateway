# 05 — Plan de implementación

Organizado por dependencias, no por versiones. Cada paquete de trabajo es parte del producto final; no hay versiones descartables. El orden refleja qué necesita qué.

## Grafo de dependencias

```
F0 Fundaciones
 └─► F1 Núcleo de mensajería (ingesta, outbox, realtime, inbox)
       ├─► F2 Canales (cloud-api, instagram-graph, baileys-gateway)   ─┐
       ├─► F3 Fuentes de datos y catálogo                             ─┤
       └─► F5 CRM: pipeline, proyectos, notas, segmentos, búsqueda    ─┤
                                                                       ▼
                                                  F4 Motor de IA (requiere F1 + F3)
                                                                       ▼
                                                   F6 Endurecimiento y operación
```

F2, F3 y F5 pueden ejecutarse en paralelo después de F1. F4 requiere F3 (herramientas de catálogo) y F1.

---

## F0 · Fundaciones

**Entregables**

1. Monorepo pnpm + Turborepo con la estructura de `01-arquitectura.md`.
2. TypeScript estricto en todos los paquetes (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`).
3. ESLint (typescript-eslint) y `dependency-cruiser` con las reglas de capas; el build falla ante violaciones.
4. `packages/config/env.ts`: validación Zod de variables de entorno al arrancar.
5. Drizzle: esquema de `02-datos.md` completo (todas las tablas, índices, `check`), primera migración, seed de desarrollo.
6. Neon: ramas para desarrollo, pruebas y preview por pull request.
7. RLS: políticas en todas las tablas de negocio y prueba automatizada que verifique aislamiento entre organizaciones.
8. Better Auth con RBAC (`memberships`, `resource_grants`) y tests de autorización.
9. Cifrado (`packages/crypto`): AES-256-GCM con `key_version` y prueba de rotación.
10. Observabilidad base: pino con `correlation_id`, OpenTelemetry, Sentry, Langfuse conectado.
11. CI en GitHub Actions: lint, typecheck, tests unitarios, tests de integración contra Postgres (Testcontainers), dependency-cruiser, build.
12. Plantilla de `ADR` para decisiones posteriores.
13. Configuración de dos niveles (doc 06): `env.ts` con el nivel 0 validado con Zod; módulo `secrets` con el cifrado AES-256-GCM, `key_version`, `fingerprint` y `SecretsPort`.
14. Asistente `/setup` (doc 06, sección 3): verificación de nivel 0, `SETUP_TOKEN`, creación del propietario, datos de instancia, secretos con prueba previa, cierre permanente. Tablas `installation` y `app_settings`.
15. Scripts `scripts/setup-keys.ts` y `scripts/rotate-master-key.ts`, y `.env.example` sin valores.
16. Pantalla `/admin/health` con estado de base, canales, gateways, jobs y realtime.
17. Higiene del repositorio: `gitleaks` en pre-commit y CI; redacción de secretos en pino y Sentry (pruebas que verifican que no aparecen en logs).

**Criterios de salida**

- `pnpm build && pnpm test` verdes en CI.
- Test de aislamiento entre organizaciones dentro de una instancia pasa: una sesión de la organización A no lee ni escribe filas de B (defensa en profundidad, ADR-009).
- Un fallo de validación de `env` impide arrancar la aplicación.

---

## F1 · Núcleo de mensajería

**Entregables**

1. `packages/contracts`: `InboundEventV1`, `OutboundMessageV1`, `RealtimeEventV1`, `ChannelCapabilities`, con tests de esquema y versionado.
2. Puertos en `packages/core/ports` y casos de uso en `packages/core/application`:
   - `ingestInbound`, `dispatchMessage`, `setAutomode`, `assignConversation`, `markRead`, `sendHumanMessage`.
3. Dominio: máquinas de estado de conversación (automode), mensaje y outbox, con tests de transición (incluidas las transiciones inválidas).
4. Ingesta: `POST /api/webhooks/[provider]/[channelId]` con verificación de firma, persistencia raw idempotente y encolado (doc 03, sección 2).
5. Inngest: `process-inbound`, `outbox-relay` (cron y `kick`), `inbound-reconcile`.
6. Relay del outbox con reclamo `SKIP LOCKED`, revalidación, backoff, estados `retry` y `dead`, y resultado `unknown`.
7. Realtime con Ably: `org:{id}:inbox` y `conv:{id}`, token endpoint con capacidades desde `resource_grants`, reconciliación por `seq` en el cliente.
8. UI (`apps/web`, con shadcn/ui):
   - Bandeja de tres columnas (lista con filtros por segmento, hilo, panel de contexto).
   - Escritura del humano con escritura optimista y estados de entrega.
   - Interruptor de automode con confirmación y registro de motivo.
   - Indicador de ventana de atención.
   - Cmd+K con `cmdk` para buscar contactos y cambiar de hilo; atajos de teclado (navegación y automode).
   - Lista virtualizada con TanStack Virtual; datos con TanStack Query.
9. Canal de prueba: adaptador `test-channel` que implementa `ChannelPort` en memoria, usado por la suite de contrato y por E2E. Es parte de la arquitectura de pruebas, no un canal de producto.
10. Pruebas: unitarias de casos de uso con dobles de puerto; integración de ingesta → outbox → envío simulado; E2E con Playwright de envío humano y recepción en tiempo real.

**Criterios de salida**

- Un mensaje inbound aparece en la bandeja en < 1 s en el caso normal.
- Reenviar el mismo webhook tres veces produce un solo mensaje.
- Un humano que escribe mientras la IA está en vuelo impide el envío de la IA (prueba de carrera con dos transacciones concurrentes).
- Desconectar el cliente y reconectar recupera todos los mensajes por `seq`, sin duplicados ni huecos.

---

## F2 · Canales

Orden: `channel-cloud-api` e `instagram-graph` son el camino principal y se implementan primero. `apps/gateway-baileys` es opcional y puede entregarse después sin bloquear el resto del producto.

**Entregables**

1. `channel-cloud-api`:
   - Envío de texto y plantillas, validación de variables contra la definición de plantilla.
   - Webhooks de mensajes y estados; mapeo de estados con avance monótono.
   - Estado de calidad del número en `channel_health_events`.
   - Alta de número con verificación de propiedad y registro en `channels`.
2. `channel-instagram`:
   - Recepción de mensajes y postbacks; envío; indicador de escritura.
   - Capacidades configurables por cuenta, sin valores fijos en el código.
3. `apps/gateway-baileys`:
   - Socket con reconexión exponencial, sesión cifrada en disco (`GATEWAY_ENCRYPTION_KEY`), flujo de QR como evento de salud.
   - Eventos entrantes: `POST` saliente firmado a `APP_URL`, sin puertos entrantes.
   - Comandos de envío: suscripción al canal Ably `gateway:{channelId}` con token restringido; acks con `providerMessageId`. Respaldo por polling a `GET /api/gateway/commands`.
   - Latidos cada 30 s y registro en la tabla `gateways`.
   - Asistente de alta desde la UI: genera el `GATEWAY_ID` y el secreto compartido, mostrado una vez.
   - Cola de salida con concurrencia 1 por JID y pausas configurables.
   - Almacén local cifrado `clientRef → providerMessageId` para `fetchStatus`.
   - Despliegue documentado para máquina local y VPS: servicio con systemd (Linux), launchd (macOS) o programador de tareas (Windows), con reinicio automático y guía de suspensión desactivada.
4. `channel-baileys-client`: cliente del lado Core con firma HMAC y timeouts.
5. Suite de contrato (`packages/contracts/test/channel-contract.ts`) ejecutada contra cada adaptador con fixtures grabados y anonimizados.
6. Pantalla de gestión de canales: alta, estado, salud, rotación de credenciales.

**Criterios de salida**

- Los tres adaptadores pasan la suite de contrato.
- Matar el gateway durante un envío produce `unknown` y no un duplicado al reconectar.
- Rechazo de webhooks con firma alterada o timestamp fuera de ventana.

---

## F3 · Fuentes de datos y catálogo (FUERA DE ALCANCE ACTUAL, 2026-11-06)

Retirado del producto actual. El conector `rest_api` queda diferido. Ver `docs/decisions/e13-alcance.md`. El contenido siguiente es el plan histórico.

**Entregables**

Alcance acotado (2026-11-06): el único conector es `rest_api`. Se retiran los conectores `postgres_readonly`, `google_sheets`, `csv_upload`, `document_upload` y `webhook_push`, y el panel de frescura de fuentes. Ver `docs/decisions/e13-alcance.md`.

1. SDK de conector (`packages/connectors`) y registro de conectores, con un único conector: `rest_api`.
2. Flujo de activación: introspección → mapeo → vista previa → activación (UI y casos de uso).
3. Motor `source-sync` (Inngest): lotes, cursor, validación por fila, `content_hash`, estado `partial`, marcado de descontinuados.
4. Búsqueda: `catalog_search`, `catalog_get` como funciones de dominio con tipos Zod de entrada y salida. Búsqueda documental (`docs_search`) pendiente de decisión (ver e13-alcance.md).
5. Motor de precios (`quote_preview`): reglas versionadas, cálculo determinista en unidades menores, pruebas de tabla (casos límite de redondeo, descuentos, impuestos).
6. Cotizaciones: modelo con líneas congeladas; estados; UI de creación manual.

**Criterios de salida**

- Sincronización completa e incremental del conector `rest_api` con fixtures.
- Una fila inválida no detiene la sincronización; queda registrada con su número de fila.
- Cambiar el precio en la fuente no altera cotizaciones emitidas.
- Pruebas de precio con cero errores de redondeo en el conjunto de casos de tabla.

---

## F4 · Motor de IA

**Entregables**

1. Perfiles de modelo y prompts versionados (`ai_model_profiles`, `prompt_versions`), con UI de edición restringida a `owner`.
2. Etapas: `context`, `analyzer`, `generator` (con herramientas), `validator` (determinista + juez), `policy`, `dispatch`.
3. Validador determinista con las reglas de `04-ia-y-fuentes.md` y `validation_findings`.
4. Política de aprobación por persona, tipo de acción y canal, con `ai_drafts`.
5. Bandeja de borradores: aprobar, editar y aprobar, rechazar.
6. Eventos `ai.step` en realtime y panel de estado en la UI.
7. Presupuesto por organización, alertas y corte a `draft_only`.
8. Langfuse: trazas por `ai_run`, datasets de evaluación, suite de evals en CI.
9. Conjunto de pruebas adversarias (inyección en mensajes de cliente, intentos de descuento, solicitudes de datos internos).
10. Muestreo de revisión humana y etiquetado.

**Criterios de salida**

- Ninguna cifra monetaria llega al canal sin coincidir con una herramienta del mismo turno (prueba con casos generados y revisados).
- Un cambio a `automode = HUMAN` a mitad del pipeline impide el envío y deja un borrador.
- Las conversaciones doradas alcanzan los umbrales de intención, tono y bloqueo definidos por persona.
- Cada `ai_run` es reproducible a partir de `input` y `prompt_version_id`.

---

## F5 · CRM comercial (FUERA DE ALCANCE, 2026-11-06)

Retirado del producto: el sistema es mensajería + IA. Ver `docs/decisions/e13-alcance.md`. Se conserva el texto como registro histórico.

**Entregables**

1. Pipeline de etapas configurable por organización (`pipeline_stages`), con transiciones registradas.
2. Proyectos (`projects`) asociados a contactos; estado y metadatos.
3. Segmentos de la bandeja (Leads, En curso, Postventa, Proveedores) derivados de `contacts.segment` y reglas configurables.
4. Notas internas (`notes`), etiquetas (`tags`) y panel lateral de contexto.
5. Asignación de conversaciones a miembros; vistas por responsable.
6. Búsqueda global (Cmd+K) sobre contactos, conversaciones, proyectos y catálogo.
7. Exportación de conversaciones y contactos (CSV y JSON), con registro en auditoría.

**Criterios de salida**

- Cambiar de etapa registra auditoría y actualiza segmentos.
- Búsqueda global responde en < 300 ms en el p95 para organizaciones con 100 000 mensajes.

---

## F6 · Endurecimiento y operación

**Entregables**

1. Pruebas de carga con k6: ráfagas de webhooks, envíos concurrentes, sincronizaciones grandes.
2. Pruebas de caos: caída del gateway, caída de Ably, latencia o error del proveedor de LLM, reinicio de Inngest, failover de Neon. Verificar que ninguna garantía de `03-mensajeria.md` se rompe.
3. Revisión de seguridad: modelo de amenazas, pruebas de RLS, revisión de cifrado, de gestión de secretos y de permisos por recurso.
4. Backups y PITR de Neon: prueba de restauración documentada y cronometrada.
5. Runbooks: canal desconectado, mensajes `unknown`, outbox en `dead`, fuente en error, presupuesto de IA agotado, reprocesamiento de `inbound_events`.
6. SLO y alertas: latencia de ingesta, tiempo hasta envío, tasa de `failed` y `unknown`, backlog del outbox, errores de sincronización.
7. Retención y purga de datos según `02-datos.md`, sección 13, con tests.
8. Documentación operativa para quien administre la agencia.

**Criterios de salida**

- SLO definidos y alertas activas durante dos semanas de operación controlada.
- Restauración de backup completada dentro del objetivo de tiempo documentado.
- Todos los runbooks probados en un ejercicio.

---

## Decisiones

### Tomadas

| # | Decisión | Resultado |
|---|---|---|
| D13 | Canal principal | WhatsApp Cloud API. Baileys es opcional, solo para casos concretos (ADR-016) |
| D5 | Hosting del gateway Baileys (si se usa) | Máquina local del cliente o VPS, mismo código. Sin teléfono como host |
| D8 | Multi-organización | Una instancia por cliente; `organization_id` se mantiene por si hay varias marcas dentro de una instancia |
| D9 | Modelo de despliegue | Repositorio open source; cada cliente hace fork y despliega su propia instancia (ADR-013) |
| D10 | Secretos | Nivel 0 en variables de entorno, nivel 1 cifrado en base desde la UI, nivel 2 opcional (ADR-010, ADR-014, doc 06) |
| D11 | Transporte de comandos al gateway | Ably con respaldo por polling; sin puertos entrantes (ADR-015) |
| D12 | Vercel automatizado desde la UI | Deshabilitado por defecto; opcional con token de uso único (doc 06, sección 3.3) |

### Pendientes

| # | Decisión | Recomendación | Impacto si cambia |
|---|---|---|---|
| D1 | Proveedor de jobs: Inngest o Trigger.dev | Inngest (concurrencia por clave y sleep probados) | Adaptador `jobs-*`; funciones casi idénticas |
| D2 | Realtime: Ably o Pusher | Ably (presencia e historial) | Adaptador `realtime-*` |
| D3 | Auth: Better Auth o Clerk | Better Auth (usuarios en nuestra base) | Tablas de auth y flujos de sesión |
| D4 | Proveedor LLM principal: Anthropic o DeepSeek para analyzer | Perfiles por rol; empezar con Anthropic y evaluar DeepSeek con evals | Solo configuración por perfil |
| D6 | Plan de Vercel para cada instancia | Documentar que el uso comercial requiere plan de pago; verificar términos vigentes | Costo fijo que asume cada cliente |
| D7 | Embeddings: proveedor y dimensión | Confirmar proveedor; `vector(1024)` como referencia | Migración de columna si cambia la dimensión |

## Riesgos del plan

| Riesgo | Mitigación |
|---|---|
| Alcance grande antes de tener datos reales | Los criterios de salida de cada paquete son verificables; cada paquete entrega valor por sí mismo (F1 ya opera la bandeja) |
| Dependencia de canal no oficial (Baileys) | Adaptador intercambiable; riesgo declarado; migración a `cloud-api` sin cambios en el núcleo |
| Gateway en máquina doméstica apagada o sin internet | Latidos y estado `offline` visibles; envíos en outbox; brechas de sincronización registradas; recomendación de VPS para uso serio |
| Cliente pierde la clave maestra | Se pierden los secretos de nivel 1 (hay que volver a introducirlos); el asistente exige guardarla en gestor de contraseñas |
| Instalación fallida por configuración incorrecta | Verificación de nivel 0 en `/setup` con mensajes accionables |
| Cliente con fork desactualizado | Migraciones hacia adelante, registro de cambios y `/admin/health` que indica versión instalada |
| Secreto de upstream filtrado en el repositorio público | `gitleaks` en CI y pre-commit; procedimiento de rotación documentado en doc 06 |
| Costos de IA sin control | Presupuesto por organización, registro por llamada, corte a `draft_only` |
| Fuentes de datos sucias | Validación por fila, cuarentena de filas inválidas, avisos de frescura |
| Dependencia de proveedores gestionados (Ably, Inngest, Neon) | Puertos en el núcleo; el costo de cambio se concentra en adaptadores |
| Errores de precio en cotizaciones | Motor determinista con pruebas de tabla; aprobación humana por defecto |
