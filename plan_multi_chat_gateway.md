## Brief de Diseño y Arquitectura del Sistema

Este documento consolida las decisiones técnicas, estructurales y funcionales tomadas para el desarrollo del **Core ERP de la Agencia**, un sistema centralizado, modular y autónomo para la gestión de interacciones con clientes a través de múltiples canales de mensajería (WhatsApp e Instagram).

---

### 1. Visión General y Objetivos del Sistema

* **Propósito:** Automatizar la atención al cliente, la clasificación de mensajes y la generación de respuestas mediante flujos multi-agente de IA, manteniendo una bandeja de entrada unificada para la agencia y los proyectos (como carpintería/mobiliario y fundación).
* **Filosofía de Arquitectura:** Desacoplamiento de componentes de red (adaptadores) y unificación de la lógica de negocio en un **Core Monolítico Modular** (patrón Puerto/Adaptador). Cero dependencias de servicios de pago recurrentes o APIs restrictivas y costosas (evitando WABA directa).

---

### 2. Estructura de Subsistemas y Repositorios

El sistema se divide en tres repositorios independientes para garantizar mantenibilidad, estabilidad y portabilidad:

#### A. Subsistema 1: WhatsApp Gateway (`whatsapp-gateway`)

* **Rol:** Adaptador agnóstico de red para WhatsApp.
* **Tecnología:** Node.js + `@whiskeysockets/baileys`.
* **Infraestructura de Despliegue:** Celular Android viejo ubicado en casa (conectado permanentemente a la corriente y Wi-Fi), ejecutando un entorno Linux mediante **Termux** con permisos de root (para control de batería al 60% mediante ACC).
* **Función:** Mantener el WebSocket activo con los servidores de WhatsApp y traducir los mensajes entrantes/salientes a peticiones HTTP (Webhooks).

#### B. Subsistema 2: Meta API Adapter / Webhooks Directos (`meta-api-adapter`)

* **Rol:** Adaptador oficial para Instagram (y opcionalmente Facebook Messenger).
* **Tecnología:** Rutas receptoras integradas directamente en el Core o microservicio ligero.
* **Infraestructura de Despliegue:** Nube directa (Vercel).
* **Función:** Recibir Webhooks oficiales de la Meta Graph API bajo la ventana de 24 horas, sin requerir hardware local.

#### C. Subsistema 3: El Core Orquestador y Frontend (`agency-core` - Monolito Modular)

* **Rol:** Cerebro central del negocio, motor de IA y panel de control.
* **Tecnología:** Next.js (App Router, TypeScript) desplegado en **Vercel** + **Neon (PostgreSQL)** como base de datos serverless.
* **Módulos internos del Core:**
1. **Endpoints de Entrada (Ingesta Normalizada):** Reciben un JSON estándar sin importar si el mensaje viene de WhatsApp o Instagram.
2. **Motor Multi-Agente (Pipeline de IA):** Flujo de procesamiento secuencial (Analizador -> Generador con Personalidad -> Validador de Seguridad).
3. **Gestión de Personalidades y Prompts:** Almacenamiento dinámico de los entrenamientos y directrices de la IA por proyecto en Neon.
4. **Control de "Automode":** Interruptor dinámico por chat para alternar entre atención autónoma de la IA o intervención manual (humano).
5. **Bandeja de Entrada Unificada (Frontend):** Interfaz web en tiempo real para visualizar conversaciones de todos los canales y chatear manualmente cuando se requiera.



---

### 3. Flujo Operativo y Normalización de Datos

1. **Recepción:** El canal externo (Celular/Baileys para WhatsApp o Meta API para Instagram) captura el mensaje del cliente.
2. **Estandarización:** El adaptador empaqueta el mensaje en un esquema JSON unificado:
```json
{
  "channel": "whatsapp" | "instagram",
  "external_user_id": "ID_o_Telefono",
  "message_text": "Texto del mensaje",
  "timestamp": "ISO-8601"
}

```


3. **Orquestación en el Core (Vercel):**
* Se almacena el mensaje en **Neon**.
* Se evalúa el estado del chat (`Automode` activo/inactivo).


4. **Pipeline de Inteligencia Artificial:**
* **Paso 1 (Analista):** Clasifica la intención y el sentimiento del usuario usando un modelo rápido y económico (*DeepSeek Flash* o equivalente).
* **Paso 2 (Generador):** Consulta la personalidad correspondiente en Neon y redacta la respuesta contextual.
* **Paso 3 (Validador):** Auditor interno que revisa coherencia, tono y restricciones antes de aprobar el envío.


5. **Despacho:** Si se aprueba, el Core guarda la respuesta en Neon y envía una orden HTTP al adaptador correspondiente (al celular local vía túnel de Cloudflare si es WhatsApp, o a la API de Meta si es Instagram) para entregársela al cliente con un retardo humano (*jitter*).

Para diseñar una experiencia de administrador de chats de alto nivel (inspirada en la fluidez de herramientas como Slack, Intercom o Discord, pero adaptada 100% a las necesidades reales de una agencia o empresa con múltiples flujos), debemos estructurar la interfaz del Frontend en tu Core de Next.js dividiéndola en zonas funcionales muy claras.

No se trata solo de ver "mensajes sueltos", sino de gestionar relaciones y estados comerciales en tiempo real.

1. El Concepto de Slack vs. Tu Bandeja de Entrada Unificada
Slack está pensado para comunicación interna por "Canales" y "Hilos". Tu sistema es una bandeja de entrada de CRM omnicanal.

En Slack hablas con empleados; aquí hablas con clientes externos (leads, en curso, postventa), proveedores y colaboradores, todo filtrado por el contexto de su relación contigo (por ejemplo, el estado de un proyecto de carpintería o de la fundación).

2. Anatomía de la Interfaz (Layout de Alta Gama)
La pantalla principal de tu bandeja de entrada (/dashboard/inbox) se divide en tres columnas limpias (diseño clásico de CRM moderno con Tailwind CSS):

┌─────────────────┬──────────────────────────────────┬─────────────────────────────┐
│ COLUMNA 1       │ COLUMNA 2                        │ COLUMNA 3                   │
│ Lista de Chats  │ Hilo de Conversación Central     │ Panel de Contexto / CRM     │
│ (Filtros y      │ (Burbujas, IA en vivo,           │ (Datos del cliente,         │
│  Segmentación)  │  Entrada manual / Automode)      │  Estado, Notas, Archivos)   │
└─────────────────┴──────────────────────────────────┴─────────────────────────────┘
3. Detalle de Cada Columna y Sus Funciones Clave
Columna 1: El Selector de Conversaciones y Segmentos (Filtros Inteligentes)
Aquí no ves una lista plana de chats; ves carpetas o pestañas basadas en el ciclo de vida del contacto (gestionadas desde tu base de datos Neon):

Filtros rápidos (Tabs):

🟢 Leads (Nuevos): Personas que escribieron por primera vez preguntando por cotizaciones.

🔵 En Curso (Proyectos Activos): Clientes actuales (ej. fabricando mobiliario o coordinando eventos de la fundación).

🟡 Postventa / Garantías: Seguimientos o soporte técnico.

🟤 Proveedores / Colaboradores: Canales internos o de aliados estratégicos.

Indicadores visuales: Cada chat muestra una pequeña insignia indicando el canal (el ícono de WhatsApp o de Instagram) y si el Automode (IA) está activo (🤖 IA) o si requiere intervención humana (👤 Manual).

Columna 2: El Hilo de Conversación (El Corazón del Chat)
El espacio principal donde ocurre la magia de la comunicación:

Línea de Tiempo Unificada: Ves los mensajes del cliente, las respuestas automáticas de la IA y tus mensajes manuales ordenados cronológicamente.

Marcadores del Workflow Multi-Agente: Si la IA está respondiendo, sutilmente puedes ver un estado en tiempo real (ej: "El agente analizador está redactando..."). Si un mensaje fue corregido por el Validador de Seguridad, puedes ver un registro interno colapsable.

El Interruptor de Control (Automode Toggle): En la parte superior del chat tienes un botón físico/digital claro: [ AI Autopilot: ON / OFF ].

Si un cliente se pone difícil o la IA no sabe qué responder, das un clic, apagas el piloto automático, y la barra de texto se habilita inmediatamente para que escribas tú a mano como humano.

Retardos Humanizados: Cuando escribes o la IA responde, el sistema simula pequeñas pausas naturales (indicador de "escribiendo...") antes de disparar el mensaje al adaptador.

Columna 3: El Panel Lateral de Contexto (CRM en Vivo)
Mientras chateas con alguien, no tienes que abrir otra pestaña para saber quién es. Este panel cambia dinámicamente según el contacto seleccionado:

Ficha del Contacto: Nombre, empresa, teléfono/canal, etiquetas (ej: Cliente VIP, Proyecto Veta Dorada).

Estado del Pipeline: Un selector desplegable para mover al cliente de etapa (Lead ➔ Cotización ➔ En Producción ➔ Entregado).

Notas Internas (Estilo Post-it): Espacio para escribir notas rápidas que la IA no lee, pero que tú o tus colaboradores necesitan recordar (ej: "A este cliente le gusta el acabado Roble Morado y paga siempre por Bancolombia").

Acciones Rápidas: Botones para disparar plantillas aprobadas, enviar cotizaciones rápidas o reasignar la conversación a otro colaborador interno de la agencia.

4. La Experiencia de Administrador de Alto Nivel (Atajos y Productividad)
Para que el manejo diario se sienta ultra profesional (al estilo de las mejores herramientas de software):

Atajos de Teclado (Keyboard Shortcuts): Poder navegar entre chats con flechas, usar Cmd + K (o Ctrl + K) para abrir un buscador global de clientes, o presionar una tecla para apagar/prender el modo IA de inmediato.

Actualizaciones en Tiempo Real (WebSockets internos): Gracias a la arquitectura de Next.js con Server-Sent Events o Supabase/Neon Realtime, si un cliente escribe a WhatsApp o Instagram, la bandeja de pantalla se actualiza sola al instante sin que tengas que recargar la página.

Múltiples Colaboradores: Como el Core está en la nube (Vercel), si tienes a otra persona ayudándote en la agencia, ambos pueden entrar al mismo panel desde distintas computadoras: verán quién está respondiendo qué, evitando duplicar esfuerzos o contestar dos veces al mismo cliente.

### Puntos Ciegos Críticos y Mitigaciones Técnicas

#### A. El cuello de botella: Vercel Serverless vs. Tiempos de LLM + Jitter
* **El Problema:** Meta y los webhooks en general exigen un `HTTP 200 OK` en menos de 5 a 10 segundos. Si el Core ejecuta de forma síncrona el flujo: `Analista (1.5s) + Generador (2s) + Validador (1.5s) + Jitter de espera (4s) = ~9s`, corres el riesgo de saturar el timeout de funciones serverless y provocar que Meta reintente el envío del mensaje en bucle infinito.
* **La Solución:** Ingesta desacoplada.
  1. El endpoint `/api/webhooks/[channel]` valida la firma, guarda el mensaje entrante en Neon, responde **`HTTP 200 OK` en < 200 ms** y delega el procesamiento.
  2. Para la ejecución en segundo plano sin levantar servidores adicionales, utiliza **Next.js `waitUntil`** (App Router en Vercel) o una cola sin servidor como **Upstash QStash** (capa gratuita muy holgada) para orquestar el pipeline multi-agente y el retraso humanizado (*jitter*) de forma asíncrona.

#### B. Sincronización Realtime en Vercel (Sin servidores de WebSockets dedicados)
* **El Problema:** Las funciones serverless de Vercel no mantienen conexiones WebSocket activas persistentes de manera eficiente.
* **La Solución:** Para la experiencia tipo Slack/Discord:
  * **Opción Ligera (Recomendada):** **Server-Sent Events (SSE)** en rutas Edge de Next.js conectadas a un canal Pub/Sub liviano (ej. Upstash Redis o Neon Logical Replication).
  * **Opción Gestionada:** Pusher o Ably en sus tiers gratuitos (soportan holgadamente cientos de miles de mensajes mensuales sin costo).

#### C. Condición de Carrera en el "Automode Toggle" (Humano vs. IA)
* **El Problema:** Si el usuario escribe manualmente mientras el pipeline de IA está procesando el mensaje en segundo plano, la IA podría responder encima del operador humano 3 segundos después.
* **La Solución:** En el **Paso 3 (Validador)**, inmediatamente antes de invocar la orden de despacho al adaptador, el sistema debe ejecutar una verificación atómica en base de datos:
  ```sql
  SELECT automode, updated_at FROM conversations WHERE id = :id AND automode = true;
  ```
  Si el operador escribió o apagó el `automode` mientras la IA pensaba, el mensaje generado se cancela o se guarda únicamente como "borrador sugerido no enviado".

#### D. Estabilidad del Gateway en Termux
* Android tiende a suspender procesos en segundo plano a pesar de tener batería conectada.
* **Medidas obligatorias en Termux:**
  * Desactivar completamente la optimización de batería para Termux (`termux-wake-lock`).
  * Levantar el proceso Node.js y el túnel con **PM2** y **Termux:Boot** para reinicio automático si el móvil se apaga/reinicia.
  * Mantener el túnel de Cloudflare autenticado con un token de servicio (`cloudflared tunnel run <token>`).

1. Mapa de Integración: Puntos Ciegos y Mitigaciones en el Core
                       [ Cliente (WhatsApp / Instagram) ]
                                       │
                                       ▼ (Mensaje Entrante)
              [ Adaptador (Celular Termux / Webhook Meta Graph) ]
                                       │
                                       ▼ (HTTP POST /api/webhooks/[channel])
┌─────────────────────────────────────────────────────────────────────────────┐
│ 1. INGESTA ASÍNCRONA (< 200 ms)                                              │
│    - Valida firma HTTP                                                      │
│    - Guarda mensaje en Neon                                                 │
│    - Dispara tarea asíncrona (Upstash QStash / waitUntil)                    │
│    - Responde 200 OK a Meta/Gateway INMEDIATAMENTE                          │
└──────────────────────────────────────┬──────────────────────────────────────┘
                                       │
                                       ▼ (Cola / Background Job)
┌─────────────────────────────────────────────────────────────────────────────┐
│ 2. PIPELINE MULTI-AGENTE Y VALIDACIÓN                                       │
│    - Agente 1 (Analista): Sentimiento e Intención                           │
│    - Agente 2 (Generador): Carga Prompt de Neon y redacta                    │
│    - Agente 3 (Validador): Audita seguridad y tono                           │
└──────────────────────────────────────┬──────────────────────────────────────┘
                                       │
                                       ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│ 3. VERIFICACIÓN ATÓMICA DE CONDICIÓN DE CARRERA                             │
│    - ¿Automode sigue activo? AND ¿No hay mensajes humanos recientes?        │
│      ├── SÍ ➔ Aplica Jitter (Human Delay) ➔ Despacha al Adaptador           │
│      └── NO ➔ Cancela envío y guarda como "Borrador Sugerido" en Neon       │
└──────────────────────────────────────┬──────────────────────────────────────┘
                                       │
                                       ▼ (Publicación Pub/Sub)
┌─────────────────────────────────────────────────────────────────────────────┐
│ 4. SINCRONIZACIÓN EN TIEMPO REAL (SSE / Upstash Redis / Ably)               │
│    - Empuja la actualización del hilo instantáneamente a la UI              │
└─────────────────────────────────────────────────────────────────────────────┘
2. Detalle Operativo de las Soluciones
A. Ingesta Asíncrona (Handling de Timeouts)
Al usar Upstash QStash (o waitUntil en Vercel Edge/Serverless Functions):

El Webhook responde 200 OK en cuestión de milisegundos a Meta o a tu celular.

QStash recibe el payload, aplica el retraso deseado (jitter) y reintenta automáticamente con backoff exponencial si por alguna razón la API de la IA falla temporalmente.

B. Sincronización Realtime para la UI Tipo Slack
Con Server-Sent Events (SSE) en rutas Edge de Next.js o un servicio como Ably/Pusher:

Tu frontend (/dashboard/inbox) mantiene una conexión pasiva de lectura.

En cuanto Neon registra un mensaje nuevo (venga de la IA, del cliente o de ti), el evento hace push a la UI sin recargar la página y sin mantener costosos servidores Node/WebSocket dedicados en Vercel.


---------

Para entender por qué descartamos la API Oficial de WhatsApp Business (WABA) en favor de un gateway independiente basado en sesiones de socket (Baileys), debemos analizar los problemas estructurales de control, operación y bloqueo que impone la infraestructura oficial de Meta.

A continuación, detallamos las razones fundamentales por las cuales WABA es incompatible con la flexibilidad que exige tu ecosistema, y por qué nuestra arquitectura reduce drásticamente el riesgo de baneo.

1. Las Razones Reales para Descartar WABA (Más allá del costo)
El rechazo a WABA no responde a una limitación presupuestaria, sino a pérdida de soberanía sobre tu propio número de teléfono y canal de comunicación:

Secuestro y Exclusividad del Número (Monopolio de la Línea):
Cuando registras un número en WABA, ese número deja de funcionarte como un teléfono normal. No puedes usar la aplicación oficial de WhatsApp en el celular, pierdes la capacidad de hacer o recibir llamadas de voz tradicionales con ese número, y quedas atrapado dentro de las interfaces de cliente aprobadas por Meta. Si quieres usar tu número de manera mixta o personal, WABA te lo prohíbe de forma absoluta.

Rigidez Absoluta en las Plantillas (Template Locking):
Con WABA, si la ventana de 24 horas de interacción con el cliente se cierra, tienes prohibido escribirle un mensaje de texto libre. Para iniciar una conversación, estás obligado a usar plantillas prediseñadas que deben ser revisadas, aprobadas y validadas por los moderadores de Meta (lo cual puede demorar horas o días), destruyendo la naturalidad de la comunicación comercial o de gestión de la fundación.

Control de Contenido y Censura:
Al operar sobre la API oficial, Meta analiza algorítmicamente cada plantilla y contenido que cruza por tus servidores. Si detectan palabras clave que consideren comerciales, políticas o sensibles (algo común en proyectos de resocialización, asesoría jurídica o industrias específicas), pueden suspender tu Business Manager de la noche a la mañana sin derecho a apelación rápida.

2. ¿Por qué nuestro riesgo de baneo es casi cero con el Gateway Híbrido?
Los bloqueos masivos en WhatsApp ocurren cuando los algoritmos anti-spam detectan patrones robóticos obvios (ej. enviar 500 mensajes idénticos por segundo desde una API oficial o una cuenta recién creada sin historial). Nuestra arquitectura mitiga esto mediante tres capas de seguridad biológica y técnica:

Uso de una Cuenta con Historial Real (Human Footprint):
El número que conectamos al gateway en Termux no es una línea virgen recién comprada que dispara mensajes en masa; es una línea con historial orgánico, contactos guardados, llamadas previas y chats activos. Para el algoritmo de WhatsApp, la cuenta se comporta como un usuario legítimo.

El Motor de Retardos (Jitter y Human Delay):
A diferencia de un script primitivo que dispara peticiones a velocidad de servidor, nuestro Core en Vercel, gestionado a través de colas asíncronas, inyecta pausas deliberadas y variables (simulando el tiempo real de lectura, escritura y titubeo humano) antes de ordenar el envío del mensaje al gateway.

Aislamiento del Tráfico y Control de Volumen:
Al operar como un canal de atención directa a clientes, proveedores y colaboradores (y no como una herramienta de marketing masivo o cold messaging), el volumen de mensajes se mantiene dentro de los umbrales de uso cotidiano de una persona o empresa real, evitando por completo las alertas de los sistemas automatizados de detección de spam de Meta.