# 07 — Plan maestro de ejecución

Este documento define **cómo se construye y se valida el producto, en qué orden y con qué puertas de aprobación**. El documento 05 describe los paquetes de trabajo y sus dependencias; este documento los organiza en etapas ejecutables, con entornos, instalación del stack y criterios de salida.

## 0. Principios de ejecución

1. **UI primero, sobre un mock sólido.** La interfaz se diseña, prueba y aprueba antes de conectarla a una base real. Así el equipo de usabilidad evalúa flujos reales sin que la infraestructura cambie el resultado.
2. **Un solo contrato, varias implementaciones.** El mock y las implementaciones reales cumplen los mismos puertos y los mismos esquemas Zod. Una suite de contrato corre contra ambas. Si el mock se desvía, la suite falla.
3. **Cada etapa termina con algo que se puede ejecutar y verificar.** No hay etapas de "solo preparar".
4. **Las puertas de aprobación son explícitas.** Una etapa no cierra hasta que su puerta está firmada por quien corresponda.
5. **Nada de producción se toca desde desarrollo.** Hay entornos separados y datos de prueba en todos los canales.
6. **Cero dependencias externas hasta el despliegue final.** Desarrollo, pruebas y revisión de UX se hacen sin cuentas, sin claves y sin red. Solo E12 requiere cuentas (Vercel, Neon, Inngest, Ably, Meta) y valores reales de entorno. La base local usa PGlite (Postgres en proceso, sin Docker) y los jobs usan el servidor de desarrollo de Inngest, que no necesita cuenta.

---

## 1. Entornos

| Entorno | Base de datos | Canales | Jobs y realtime | IA | Uso |
|---|---|---|---|---|---|
| **`mock`** | Ninguna (repositorios en memoria con fixtures) | Canal simulado | Ejecución en proceso, síncrona y determinista | LLM simulado con respuestas guionadas | Solo desarrollo de UI/UX. **No es modo de operación real.** La app opera con Baileys real (QR) y `DATA_MODE=live`. |
| **`local`** | Postgres en Docker o rama de Neon de desarrollo | Canal simulado o Cloud API de prueba | Inngest dev server; Ably en cuenta de desarrollo | Proveedor real con límite de presupuesto bajo | Desarrollo de backend |
| **`staging`** | Rama de Neon de pruebas | Número de prueba de Meta (WABA sandbox) | Inngest y Ably de pruebas | Proveedor real con evals | Integración, pruebas de canal, demos internas |
| **`preview`** | Rama de Neon por pull request | Sin canales reales | Inngest y Ably de pruebas | Modo mock o real con presupuesto mínimo | Revisión de cambios |
| **`production`** (instancia del cliente) | Neon del cliente | Canales reales del cliente | Cuentas del cliente | Claves del cliente | Operación |

Selección de entorno con una sola variable: `DATA_MODE = mock | live`, más `CHANNEL_MODE = simulated | real`. Los valores inválidos hacen fallar el arranque (validación de nivel 0, doc 06).

**Regla:** `DATA_MODE=mock` no puede activarse en `production`. El arranque lo rechaza.

---

## 2. Instalación del stack

### 2.1 Herramientas locales

| Herramienta | Para qué | Notas |
|---|---|---|
| Git y GitHub CLI (`gh`) | Control de versiones, PRs | Inicializar el repositorio antes de E1 |
| Node.js LTS | Runtime | Fijar la versión en `.nvmrc` y `engines` |
| pnpm | Gestor de paquetes del monorepo | Fijar versión con `packageManager` |
| Docker (Desktop o Engine) | Postgres local, Testcontainers | Solo desde E5; no es necesario para `mock` |
| Vercel CLI | Vincular proyecto, variables de desarrollo | Opcional en local |
| Inngest CLI | Servidor de desarrollo de jobs | Desde E6 |
| Playwright | E2E de la bandeja | Desde E3 |
| Storybook | Catálogo de componentes en todos sus estados | Desde E3 |
| gitleaks | Detección de secretos en commits | Desde E1 |

Las versiones exactas se verifican al instalar; este documento no las fija.

### 2.2 Cuentas y servicios

Las cuentas se crean a nombre de quien opera cada instancia. El equipo de desarrollo no comparte credenciales personales.

| Servicio | Etapa en que se necesita | Costo inicial |
|---|---|---|
| GitHub | E1 | Gratuito |
| Vercel | E1 para preview; E12 para instancia | Gratuito para desarrollo; plan de pago para uso comercial (verificar términos vigentes) |
| Neon | E5 | Gratuito para desarrollo |
| Inngest | E6 | Gratuito para desarrollo |
| Ably | E6 | Gratuito para desarrollo |
| Meta for Developers (WhatsApp Cloud API y Instagram) | E7 | Gratuito en entorno de prueba |
| Proveedor de LLM (Anthropic, DeepSeek u otro) | E9 | Por uso; presupuesto de desarrollo definido de antemano |
| Sentry | E1 (opcional) | Gratuito para desarrollo |
| Langfuse | E9 | Gratuito o autoalojado |

### 2.3 Variables por entorno

| Variable | `mock` | `local` | `staging` | `production` |
|---|---|---|---|---|
| `DATA_MODE` | `mock` | `live` | `live` | `live` |
| `CHANNEL_MODE` | `simulated` | `simulated` o `real` | `real` | `real` |
| `DATABASE_URL` | No requerida | Local o Neon dev | Neon staging | Neon del cliente |
| `ENCRYPTION_MASTER_KEY` | Generada para desarrollo | Generada para desarrollo | Generada para staging | Generada por el cliente |
| `AI_BUDGET_USD_DAILY` | — | Bajo (ej. 1) | Bajo | Definido por el cliente |

Los valores reales nunca se escriben en archivos del repositorio: viven en `.env.local` (ignorado por git) o en el gestor de variables del entorno correspondiente.

---

## 3. Etapas

Cada etapa tiene: objetivo, entregables, puerta de salida y responsable de la puerta.

### E0 · Preparación (sin código)

**Objetivo:** tener cuentas, herramientas y decisiones pendientes cerradas.

**Entregables:**
- Herramientas de 2.1 instaladas y verificadas.
- Cuentas de 2.2 creadas (las de E1 y E5 como mínimo).
- Decisiones D1 a D4 y D7 (doc 05) confirmadas.

**Puerta:** `pnpm -v`, `node -v`, `git --version` y `gh auth status` responden. Decisiones registradas en `docs/decisions/`.

---

### E1 · Fundaciones de código

**Objetivo:** un monorepo compilable, con reglas de arquitectura y contratos.

**Entregables:**
- Estructura de `01-arquitectura.md`, sección 4.
- TypeScript estricto, ESLint, `dependency-cruiser` con las reglas de capas.
- `packages/contracts` con los esquemas de `InboundEventV1`, `OutboundMessageV1`, `RealtimeEventV1`, `ChannelCapabilities` y los tipos de IA y de fuentes.
- `env.ts` con validación de variables por entorno (sección 2.3).
- CI con lint, tipos, pruebas unitarias, dependency-cruiser y gitleaks.
- `.env.example` sin valores.

**Puerta:** CI verde en un pull request de prueba. Un import que viola capas hace fallar el build. Un valor secreto de prueba en un commit es bloqueado por gitleaks.

---

### E2 · Modo mock

**Objetivo:** un sistema completo que funciona sin red, sin base de datos y sin cuentas externas, con datos deterministas.

**Adaptadores mock** (implementan los mismos puertos que los reales):

| Puerto | Implementación mock | Comportamiento |
|---|---|---|
| Repositorios | Almacenes en memoria con las mismas reglas de unicidad e índices lógicos | Pierde estado al reiniciar; se recarga desde fixtures |
| `ChannelPort` | Canal simulado | Acepta envíos, genera estados `sent`, `delivered`, `read` con retardos configurables; simula errores transitorios y permanentes |
| `RealtimePort` | Bus en proceso con la misma forma de eventos | Entrega a la UI por SSE local |
| `JobPort` | Ejecución síncrona o en cola en memoria con los mismos pasos | Permite avanzar el tiempo manualmente en pruebas |
| `LLMPort` | Respuestas guionadas por escenario, validadas con los mismos esquemas Zod | Permite probar los caminos de aprobación, escalado y bloqueo |
| `DataSourcePort` | Catálogo de fixtures | Mismos tipos que un conector real |
| `SecretsPort` | Valores falsos cifrados con una clave de desarrollo | Mismo flujo de cifrado que producción |
| `Clock` | Reloj controlable | Pruebas de ventana de 24 horas, jitter y reintentos |

**Fixtures:**
- Una organización de ejemplo (carpintería) y otra de fundación.
- Entre 20 y 40 contactos con distintos segmentos, conversaciones de varios tamaños, un catálogo de unos 100 productos con precios en unidades menores, proyectos y etapas del pipeline.
- Escenarios nombrados que se activan con un parámetro: `inbox-vacia`, `cliente-enojado`, `envio-fallido`, `envio-desconocido`, `ventana-cerrada`, `conflicto-automode`, `datos-desactualizados`, `llm-lento`, `llm-error`.

**Suite de contrato:** las pruebas de `packages/contracts/test/` corren contra cada adaptador mock y contra cada adaptador real que se implemente después. Un mock que no cumple un contrato no se puede fusionar.

**Puerta:** la aplicación arranca con `DATA_MODE=live` y Baileys vinculado por QR real sin Docker ni red externa a Meta. Los casos de uso principales (recibir mensaje, responder, activar o desactivar IA, aprobar borrador, crear cotización) funcionan de punta a punta con el canal real.

---

### E3 · Interfaz sobre mock

**Objetivo:** la bandeja completa, en todos sus estados, sin backend real.

**Entregables:**
- Bandeja de tres columnas (`01-arquitectura`, doc 05 F1).
- Componentes con shadcn/ui en Storybook, con cada estado: vacío, cargando, error, desconectado, ventana cerrada, envío en curso, enviado, fallido, desconocido, borrador pendiente, IA escribiendo, conflicto de automode.
- Cmd+K, atajos de teclado, lista virtualizada.
- Responsive mínimo para tableta y escritorio. Móvil queda fuera de alcance inicial.
- Textos de interfaz en español, en un único archivo de cadenas para facilitar revisión.
- Pruebas E2E con Playwright contra el canal real vinculado por QR (Baileys) con escenarios reales de envío y recepción.
- Capturas de referencia de cada estado para revisión visual.

**Puerta:** todas las pruebas E2E pasan en mock. Storybook muestra todos los estados listados. Ninguna acción de la UI queda sin respuesta visible (carga, éxito o error).

---

### E4 · Gate de usabilidad

**Objetivo:** validar que la interfaz se entiende y se puede usar sin ayuda antes de congelar los contratos de UI.

**Qué se evalúa:**

| Tarea | Escenario |
|---|---|
| T1 | Atender un chat nuevo de un lead y responder una pregunta de precio |
| T2 | Tomar un chat de la IA y escribir manualmente |
| T3 | Aprobar o editar un borrador de la IA que requiere aprobación |
| T4 | Recuperarse de un envío fallido |
| T5 | Encontrar un cliente con Cmd+K y mover su etapa en el pipeline |
| T6 | Crear una cotización desde una conversación |
| T7 | Entender por qué la IA escaló una conversación |

**Método:** el equipo de usabilidad define el número de participantes y el protocolo (pruebas moderadas con tareas guiadas, con grabación de pantalla y observación). Propuesta inicial: participantes que representen a operadores reales de la agencia.

**Métricas propuestas** (el equipo de usabilidad las confirma o ajusta):
- Éxito en tareas críticas (T1 a T4): objetivo de 90% o más, sin ayuda.
- Errores por tarea: registrados y clasificados por severidad.
- Tiempo por tarea: referencia contra la versión anterior, si existe.
- Escala de usabilidad del sistema (SUS): objetivo de 75 o más.

**Ciclo:** las observaciones se convierten en cambios en E3 y se vuelve a probar. Un ciclo de cambios es una iteración de E3 seguida de nueva evaluación de las tareas afectadas.

**Puerta:** el equipo de usabilidad firma la aprobación de los flujos T1 a T7 y de los estados de E3. Hasta esa firma, los contratos de UI (props de componentes y forma de los datos que consume la UI) pueden cambiar.

---

### E5 · Base de datos real

**Objetivo:** reemplazar los repositorios mock por Postgres sin cambiar la UI ni los casos de uso.

**Entregables:**
- Postgres local con PGlite (sin Docker, sin cuenta). Si más adelante hace falta un Postgres de servidor, Docker Compose. Neon solo en E12.
- Esquema Drizzle de `02-datos.md`, migraciones y seed equivalente a los fixtures del mock.
- Repositorios reales que pasan la misma suite de contrato que el mock.
- RLS y su prueba de aislamiento entre organizaciones.
- Transacciones del outbox y del despacho con CAS (doc 03), con pruebas de concurrencia (dos transacciones simultáneas).

**Puerta:** la suite de contrato pasa con repositorios reales. Las pruebas de concurrencia de despacho y de idempotencia de ingesta pasan. La UI de E3 funciona con `DATA_MODE=live` sin cambios de código.

---

### E6 · Jobs y realtime reales

**Objetivo:** que el procesamiento en segundo plano y el realtime funcionen con sus proveedores reales en desarrollo.

**Entregables:**
- Inngest con su servidor de desarrollo local: `process-inbound`, `outbox-relay`, `inbound-reconcile`, `source-sync` y `ai-pipeline` (esta última con LLM simulado hasta E9).
- Ably en cuenta de desarrollo: canales `org:{id}:inbox` y `conv:{id}`, token endpoint con capacidades restringidas.
- Prueba de reconexión: cortar la conexión del cliente y recuperar por `seq`.
- Prueba de reintentos: forzar errores transitorios en el canal simulado y verificar backoff y estado `dead`.

**Puerta:** un mensaje entrante simulado aparece en la UI en menos de un segundo. Un reenvío del mismo evento produce un solo mensaje. Un corte de red recupera los mensajes sin duplicados ni huecos.

---

### E7 · Canal WhatsApp Cloud API en staging

**Objetivo:** recibir y enviar mensajes reales con el número real de WhatsApp vinculado vía Baileys (sesión QR real), asumiendo los riesgos de un uso medido y sensato.

**Entregables:**
- Número real de WhatsApp vinculado al gateway Baileys mediante sesión QR real. Registro del canal en la UI con el secreto compartido mostrado una vez.
- Adaptador `cloud-api` completo (doc 03, sección 7.1), con plantillas de prueba.
- Verificación de firma `X-Hub-Signature-256` y verificación de suscripción.
- Webhook expuesto a internet para desarrollo: la instancia de `staging` en Vercel (preferido) o un túnel temporal.
- Pasar la suite de contrato de canal con fixtures grabados y anonimizados.
- Pruebas de sincronía: caída simulada de la base (el webhook devuelve `503`), reintento de Meta, sin duplicados.

**Puerta:** un mensaje real enviado desde un teléfono real vinculado por QR aparece en la bandeja. Una respuesta de la UI llega al teléfono real. Los estados `delivered` y `read` se reflejan. Una caída del gateway registra la brecha sin perder el mensaje en el outbox.

---

### E8 · Prueba opcional con Baileys en el PC del titular

**Objetivo:** validar el adaptador `baileys-gateway` en condiciones reales, aceptando de antemano las limitaciones de sincronía. Es un experimento, no parte del producto principal.

**Condiciones previas:**
- Número **desechable o de prueba**, distinto de cualquier línea comercial.
- Aceptación por escrito del riesgo de restricción de la cuenta (documentado en `audit_log` al crear el canal).
- Equipo encendido durante la prueba; no se espera continuidad.
- Sin datos de clientes reales en esta prueba.

**Entregables:**
- `apps/gateway-baileys` mínimo: sesión cifrada, eventos entrantes firmados por HTTPS, comandos por Ably, latidos.
- Alta del gateway desde la UI, con secreto mostrado una vez.
- Registro de brechas de sincronía cuando el gateway estuvo apagado.

**Criterios de aceptación de la prueba** (todos asumen las pérdidas de sincronía conocidas):
- Un mensaje recibido con el gateway encendido aparece en la bandeja y activa la IA en modo simulado o real.
- Un envío desde la UI llega al destinatario de prueba.
- Apagar el gateway y encenderlo marca la brecha en la conversación. No se exige recuperar mensajes perdidos.
- Ningún envío se duplica tras reconexión.

**Puerta:** el responsable del experimento registra resultados y decide si el adaptador continúa, se rediseña o se descarta. Esta puerta no bloquea el resto de etapas.

---

### E9 · Motor de IA

**Objetivo:** pipeline completo de análisis, generación y validación, primero con LLM simulado y luego con proveedor real.

**Entregables:**
- Etapas `context`, `analyzer`, `generator` con herramientas, `validator` (determinista y juez), `policy`, `dispatch` (doc 04).
- Herramientas `catalog_search`, `catalog_get`, `quote_preview`, `docs_search`, `project_status`.
- Validador determinista de grounding de cifras, con pruebas de tabla.
- Conjunto de evals en Langfuse con conversaciones doradas por persona.
- Pruebas adversarias (inyección en mensajes, intentos de descuento, solicitudes de datos internos).
- Presupuesto por organización con corte a `draft_only`.

**Puerta:** con LLM simulado, todos los escenarios del mock de IA pasan. Con proveedor real, las evals superan los umbrales definidos por persona, las pruebas adversarias no producen envíos indebidos y el presupuesto se corta en la prueba.

---

### E10 · Fuentes de datos y catálogo (FUERA DE ALCANCE ACTUAL)

Retirada del producto actual; el conector `rest_api` queda diferido. Ver `docs/decisions/e13-alcance.md`. El texto siguiente es el plan histórico.

**Objetivo:** conectar catálogos y precios de la agencia.

**Entregables:** conector `rest_api` de doc 04, motor `source-sync`, flujo de mapeo con vista previa, búsqueda estructurada y vectorial, motor de precios con pruebas de tabla, cotizaciones con líneas congeladas.

**Puerta:** sincronizaciones completas e incrementales con fixtures del conector `rest_api`. Una fila inválida no detiene la sincronización. Cambiar un precio en la fuente no altera cotizaciones emitidas.

---

### E11 · CRM comercial (FUERA DE ALCANCE, 2026-11-06)

Retirado del producto: el sistema es mensajería + IA. Ver `docs/decisions/e13-alcance.md`. El texto siguiente es el plan histórico.

**Objetivo:** pipeline, proyectos, segmentos, notas, etiquetas, asignación y búsqueda global.

**Entregables:** doc 05, F5. Cada cambio de UI pasa por la misma revisión de E4 si altera un flujo ya aprobado.

**Puerta:** cambios de etapa auditados y reflejados en segmentos. Búsqueda global dentro del objetivo de latencia con datos de volumen.

---

### E12 · Instalación de instancia y endurecimiento

**Objetivo:** que un cliente pueda desplegar su instancia desde cero siguiendo la documentación.

**Entregables:**
- Prueba de instalación completa en un proyecto de Vercel y una base de Neon nuevos, siguiendo solo `06-instalacion-y-secretos.md`.
- Asistente `/setup` probado de principio a fin.
- Pruebas de carga con k6, pruebas de caos según doc 05, F6.
- Runbooks probados. Revisión de seguridad.
- `/admin/health` operativo.

**Puerta:** una persona que no participó en el desarrollo completa la instalación sin ayuda, dentro del tiempo que definan los responsables. Los runbooks se ejecutan en un ejercicio.

---

## 4. Secuencia y paralelismo

```
E0 ─► E1 ─► E2 ─► E3 ─► E4 (gate UX) ──────────────┐
                   │                                 ├─► E5 ─► E6 ─► E7 ─┬─► E9 ─► E10 ─► E11 ─► E12
                   └─► (backend preparatorio) ───────┘                    │
                                                                          └─► E8 (opcional, en paralelo desde E6)
```

- E4 bloquea la congelación de contratos de UI, no el trabajo de backend ya definido en E5.
- E8 puede correr en paralelo a E7 o después, sin bloquear el camino principal.
- E9 y E10 pueden avanzar en paralelo una vez que E6 está listo, porque dependen de los puertos, no de la UI final.

### 4.1 Política de dependencias

Esta política evita el "dependency hell". Aplica a todo el monorepo y es obligatoria.

**Versiones**
- Ninguna versión se escribe de memoria. Se consulta el registro (`npm view <paquete> version`) y se fija con `pnpm add -E`.
- Versiones exactas en el lockfile; sin rangos inventados.
- Versiones compartidas (TypeScript, Zod, Vitest, tipos de Node, React) se definen una sola vez en el bloque `catalog:` de `pnpm-workspace.yaml`. Los paquetes referencian `catalog:`.
- Node se fija con `.nvmrc` y `engines`. Se usa la LTS activa; una versión no LTS requiere justificación escrita.

**Alcance**
- Un paquete del monorepo existe cuando una etapa lo necesita. No se crean paquetes vacíos "por si acaso".
- Cada paquete declara solo las dependencias que usa. `secrets` usa `node:crypto`, sin paquetes externos.
- Las dependencias de frameworks grandes (Next.js, Storybook, Playwright) entran en la etapa que las necesita, no antes.
- Diferido hasta E12: Better Auth y cualquier SDK de proveedor real. En mock, esos puertos tienen implementaciones simuladas.

**Instalación por capas**
- Orden: raíz → `contracts` → `core` → `config` → `db` → `web`.
- Cada capa termina con `pnpm install --frozen-lockfile`, `typecheck`, `test` y `lint` en verde, y un commit local.
- Una capa roja detiene la siguiente. No se apilan cambios sobre una base que no compila.

**Control de conflictos**
- Antes de añadir una dependencia: `pnpm why <paquete>` para ver si ya existe otra versión en el árbol.
- Dos versiones de un paquete crítico (TypeScript, Zod, React) es un conflicto bloqueante: se resuelve con el catálogo, no con `overrides` ad hoc.
- Los `overrides` y `resolutions` requieren una entrada en `docs/decisions/` con su motivo y la fecha en que se revisan.
- Los scripts de instalación de paquetes nativos se permiten con `pnpm.onlyBuiltDependencies` en el `package.json` raíz, no con `.npmrc` improvisados.

**Higiene**
- `pnpm outdated` y `pnpm audit` se ejecutan al cerrar cada etapa; los resultados se registran en `docs/decisions/estado.md`.
- Las actualizaciones de versión mayor se hacen en un cambio aislado, con su propio commit y sus pruebas.
- El lockfile se versiona. Un cambio de lockfile sin cambio de `package.json` se justifica en el mensaje del commit.

**Señales de alarma** (detener el trabajo y resolver antes de seguir)
- Un `pnpm install` que pasa en una máquina y falla en otra.
- Dos versiones de TypeScript, Zod o React en el árbol.
- Un `overrides` sin explicación.
- Un paquete añadido sin verificar su versión en el registro.
- Código de un paquete escrito sin que `typecheck` haya corrido.

## 5. Definición de terminado

Una etapa está terminada cuando:

1. Su puerta de salida se cumple y queda registrada (con fecha y responsable) en `docs/decisions/` o en el registro de la etapa.
2. Las pruebas de su alcance pasan en CI.
3. La documentación afectada está actualizada.
4. No quedan cambios de contrato sin registrar en el changelog de contratos.

## 6. Riesgos de ejecución

| Riesgo | Mitigación |
|---|---|
| El mock se aleja de la realidad | Suite de contrato común; fixtures derivados de datos reales anonimizados cuando estén disponibles |
| La UI se aprueba con datos que no representan la carga real | E4 incluye escenarios de volumen en mock (listas de cientos de conversaciones) |
| Aprobación de UX bloquea el avance | El gate congela contratos de UI, no el backend; las observaciones se acotan a flujos T1 a T7 |
| Meta rechaza la aplicación o tarda en aprobar permisos | No aplica: se usa número real vinculado vía Baileys QR, sin depender de la API oficial de Meta ni de número de prueba. |
| Costos de IA durante el desarrollo | Presupuesto diario bajo en `local` y `staging`; evals con muestras pequeñas por defecto |
| Desarrollador prueba con datos reales por error | La app opera con número real vinculado vía Baileys QR; el modo mock solo se conserva como referencia de pruebas internas y no se lanza en operación. |
| Baileys contamina el diseño del producto | E8 es un experimento con criterios propios; no se agregan dependencias del producto para acomodarlo |
