# Diagnóstico de ergonomía cognitiva — MultiChat Gateway (usuario novato)

**Alcance:** `apps/web` (Next.js, textos en español), lanzador `scripts/launcher/` y gateway `apps/gateway-baileys`.
**Fecha de la revisión:** 2026-12-05. **Rama:** `ux/sincronizacion-lanzador-qa`.
**Estado:** solo diagnóstico. No se ha modificado código ni se ha hecho commit.

---

## Resumen ejecutivo

Un novato no puede completar hoy el recorrido completo de forma autónoma. El problema principal no es visual. Es de **modelo mental y de rutas bloqueadas**:

1. **El alta exige dos mundos.** El lanzador de doble clic abre la app, pero la vinculación de WhatsApp pide otro comando en "la carpeta del proyecto" con `pnpm`. El lanzador no menciona al gateway (`scripts/launcher/multichatgateway.sh:313-315`).
2. **Los operadores no pueden llegar a su trabajo.** Canales y Fuentes exigen `admin:manage`, el menú los oculta y la ruta redirige en silencio a la bandeja. Además no existe ninguna forma en la app de dar de alta a un operador ni de recuperar una contraseña (`api/auth/register/route.ts:10-11`).
3. **Hay funciones que el guion de pruebas da por existentes y no existen.** T6 (cotización), T7 (motivo del escalado) y la edición de borradores de T3 no tienen UI. El motivo de la IA (`strings.ts:155-162`) está definido y no se usa en ningún componente.
4. **Varias superficies mienten o no responden.** La cabecera de la bandeja muestra "Conectado" de forma fija. El botón "Comprobar estado" de un mensaje "Desconocido" dispara un reintento que el servidor rechaza, y el cliente descarta el error. Contactos, catálogo y proyectos muestran vacío aunque el CRM tenga datos.
5. **El vocabulario no tiene glosario.** Para la misma idea aparecen "organización", "instancia", "agencia" y "equipo", y "canal" y "fuente" para cosas distintas. Hay además rutas internas visibles (`docs/06 paso 1`, `pnpm setup:instance`).

**Recuento de hallazgos:** 39 en total. Severidad 4: 2. Severidad 3: 19. Severidad 2: 14. Severidad 1: 4.

**Lo que sí funciona** (sección "Lo que funciona"): el asistente de WhatsApp en tres pasos con indicador de paso, los avisos de acceso con título y acción, la gestión honesta de envíos "Fallido" y "Desconocido", el aviso de conflicto de modo, la paleta Cmd+K con búsqueda por contacto y la sincronización automática al abrir.

---

## Metodología

- **Lectura directa del código.** Se leyeron las rutas de `apps/web/src/app/**` (registro, acceso, setup, canales, sources, inbox, contacts, catalog, projects, settings, ajustes/ia), `components/inbox/**`, `components/ui/**`, `lib/strings.ts` completo, `layout-shell.tsx`, `page.tsx`, `first-use.ts`, el lanzador completo, `gateway-baileys/src/config.ts` (variables requeridas), `packages/core` (`retryMessage`) y los documentos `docs/ux-review/*.md` y `docs/qa/examen-qa.md`.
- **Recorrido simulado.** Se recorrió el viaje desde el doble clic hasta el primer mensaje y después las tareas T0 a T7 del guion. En cada paso se anotaron: qué ve, qué debe entender, qué decide, cuántos clics, qué término desconoce y qué lo bloquea.
- **Recuento de cifras base** con `grep` sobre el código (cadenas con jerga, usos de `text-[10px]`, etc.). Las cifras son reproducibles con los comandos de la sección de métricas.
- **Cada hallazgo lleva ruta y línea** verificadas en el árbol actual.

### Verificación de la auditoría previa

| Punto de la auditoría previa | Resultado | Evidencia |
|---|---|---|
| Conceptos solapados (canal, fuente, gateway, historial, proveedor, perfil, Catálogo, Proyectos) | **Confirmado.** Se añade la superposición de organización, instancia, agencia y equipo (CG-21). | `strings.ts:14-15, 273, 447, 502-503, 533-534, 655-657` |
| `/sources` y `/canales` exigen `admin:manage`, y el guion T0 asigna la tarea a "operadores" | **Confirmado.** Además la redirección es silenciosa (CG-30). | `canales/page.tsx:33`, `sources/page.tsx:38`, `layout-shell.tsx:68-69`, `guion-pruebas-T1-T7.md:6` |
| "Cerrar sesión" deshabilitado | **Confirmado.** Además el menú no muestra nombre ni rol (CG-20). | `layout-shell.tsx:144`, `strings.ts:23` |
| `/projects` con lista fija vacía y buscador sin acción | **Confirmado.** Mismo patrón en Contactos y Catálogo (CG-06). | `projects/page.tsx:37, 45`; `contacts/page.tsx:32`; `catalog/page.tsx:32` |
| Jerga en strings | **Confirmado.** 25 líneas de `strings.ts` con términos técnicos (criterio amplio, ver métricas). | `strings.ts:17, 290-292, 522, 542, 674, 676, 683` |
| Paso 1 de WhatsApp exige una terminal | **Confirmado.** El comando es `pnpm --filter gateway-baileys dev`. | `pairing-code.ts:62, 66`; `whatsapp-wizard.tsx:247-258`; `strings.ts:334` |
| Aviso "modo mock" en la portada | **Matizado.** En modo live, `page.tsx:19-26` siempre redirige y el aviso no se muestra. El lanzador fuerza `DATA_MODE=live` (`multichatgateway.sh:281-282`), así que el novato del lanzador no lo ve. Sí aparece en despliegues mock. | `page.tsx:14-29`, `strings.ts:613-615` |
| Sin ayuda contextual para modo IA, borrador, escalado y perfil | **Confirmado.** No hay glosario ni ayuda de término. Solo hay `title` en dos botones. | `conversation-view.tsx:172`, `conversation-list.tsx:119` |

**Discrepancia documental.** `plan-mejora-ux.md` marca la Fase 0 y la Fase 1 como "Implementadas" (líneas 65-68). Sin embargo, el criterio de 0.2 ("un solo control de cuenta que muestra datos de la sesión") no se cumple (`layout-shell.tsx:129-147`), y el criterio de 1.5 ("sin secretos a mano") tampoco se cumple, porque el alta necesita dos comandos en dos sitios. El examen QA dice que NAV-02 comprueba que el grupo "Configurar" no aparece para el operador, pero el código sí lo muestra con "Catálogo" (ver CG-36).

### Limitaciones

- **No se ha ejecutado el navegador.** No hay capturas de pantalla ni comprobación de maquetación real. Las afirmaciones de visibilidad en móvil se basan en clases de Tailwind (`hidden … md:flex`). Hay capturas en `docs/ux-review/capturas/`, pero no las revisé visualmente.
- **No hay WhatsApp real ni gateway en marcha.** El comportamiento del gateway al arrancar sin configuración se infiere de `config.ts:140-148`.
- **No se han vuelto a ejecutar las pruebas del examen QA.** Se citan sus resultados tal como constan en el documento.

---

## Viaje del novato

Supuesto: equipo Linux de escritorio sin Node 22, pnpm ni el repositorio preparado, y usuario sin experiencia técnica. Los clics son aproximados.

| # | Paso y pantalla | Qué ve | Qué debe entender | Decisión | Clics | Término desconocido | Qué lo bloquea |
|---|---|---|---|---|---|---|---|
| 0 | Doble clic en el acceso directo | Una ventana de terminal (`Terminal=true` en el `.desktop`) con "MultiChat Gateway (puerto 50298)" y líneas de instalación | Que es una aplicación que corre en su equipo y que la ventana debe quedar abierta | Ninguna | 1 | Puerto, pnpm, log | Falta de Node 22, pnpm, openssl, flock o setsid: mensaje técnico (`multichatgateway.sh:212`). Primera vez: `pnpm install` (`:242-243`) |
| 1 | Navegador en `/` y redirección a `/registro` | "Primer uso: crea tu organización" | Que esta cuenta es la del administrador | Rellenar 4 campos | 1 + 4 + enviar | Organización, administrador | Error del servidor concatenado en una sola alerta (CG-34) |
| 2 | Tras crear la cuenta, `/canales` | Tarjeta "WhatsApp (QR)" y "Paso 1 · Conecta el gateway" con formulario "Nombre del gateway" | Qué es un gateway y por qué hay que ponerle nombre | Escribir "Oficina" y crear | 2 | Gateway, latido | El concepto aparece sin definir (CG-21) |
| 3 | Comando generado | Bloque `env GATEWAY_PAIRING_CODE=… pnpm --filter gateway-baileys dev` con caducidad de 30 min | Que debe abrir **otra** terminal, ir a "la carpeta del proyecto" y pegar el comando | Copiar, abrir terminal, navegar, pegar | 4-6 | Carpeta del proyecto, `--filter`, variable de entorno | Bloqueo fuerte (CG-17). El novato no sabe dónde está el proyecto |
| 4 | Espera | "Esperando a que el gateway se conecte con la app…" (refresco cada 5 s) | Que el sistema se está sincronizando | Esperar | 0 | Latido | Si no llega la señal, "Gateway no detectado" con el comando de arranque, que falla en un equipo nuevo (CG-16) |
| 5 | Paso 2 "Escanea el QR" | QR y "WhatsApp › Dispositivos vinculados › Vincular un dispositivo" | Qué hacer en el teléfono | Escanear en el teléfono | 4-6 en el teléfono | Dispositivos vinculados | QR caduca a los 120 s (`canales/page.tsx:22`); "Actualizar QR" está bien resuelto |
| 6 | Paso 3 "Listo" | "Conectado", último latido, versión, última sincronización | Que WhatsApp ya está conectado | Ir a Fuentes | 1 | Versión, latido | Ninguno |
| 7 | `/sources` | Tabla con "Conectado" (no "Activo"), botón "Sincronizar" | Que debe sincronizar cada fuente | Pulsar | 1 | Fuente frente a canal | "Activo" no aparece (CG-28) |
| 8 | Bandeja `/inbox` | "No hay conversaciones. Cuando lleguen mensajes aparecerán aquí." sin botón | Que debe esperar | Esperar | 0 | Ninguno | Sin siguiente paso (CG-04). En móvil no hay lista (CG-05) |
| 9 | Llega un mensaje | Lista con avatar, "IA activa" o "Humano", y en la conversación "Ventana abierta" | Si lo atiende la IA o él, y qué significa la ventana | Abrir la conversación | 1 | IA activa, ventana de 24 h, modo | Modelo de modo confuso (CG-13) |
| 10 | Responder | Campo de texto y "Enviar"; burbuja con "En cola", "Enviando", "Enviado" | Que el mensaje sale | Escribir y enviar | 2 | En cola | Ninguno si funciona bien |

**Total de clics** hasta el primer mensaje, sin contar las tareas en la terminal y en el teléfono: unos 12-15, con un cambio de aplicación en el paso 3 y otro en el paso 5.

### Recorrido de un operador (no propietario)

- **Acceso.** `/acceso` no tiene enlace de recuperación de contraseña (`login-form.tsx`, sin "olvid"/"restablec" en el código). Sí tiene "Crea una cuenta" (`login-form.tsx:160-165`), que lleva a un callejón sin salida tras el primer uso (CG-19).
- **Bandeja.** Funciona con `inbox:read`. Los grupos "Configurar" y "Admin" no aparecen salvo "Catálogo" (`layout-shell.tsx:65-72`).
- **Canales, Fuentes y Ajustes.** No aparecen en el menú. Si el operador escribe la URL, es redirigido a `/inbox` sin explicación (CG-30).
- **Alta.** No existe ninguna pantalla para crear al operador (CG-02). El guion asume operadores reales que ya tienen cuenta.

### Tareas T0 a T7 (guion `docs/ux-review/guion-pruebas-T1-T7.md`)

| Tarea | Viabilidad en la UI actual | Qué lo impide o lo complica |
|---|---|---|
| **T0** Conectar WhatsApp y sincronizar | **Parcial.** Factible con un propietario que sepa usar una terminal. Un operador no puede hacerlo. | Dos comandos y dos ventanas (CG-16, CG-17). Estado de fila "Conectado" en lugar del "Activo" que pide el criterio (CG-28). Canales y Fuentes ocultos al operador (CG-30). |
| **T1** Atender un lead y responder el precio | **Parcial.** Se encuentra la conversación, pero no el precio. | El catálogo está vacío y sin alta (CG-07). En móvil no hay lista (CG-05). No hay filtro por segmento "Leads" (CG-25). |
| **T2** Tomar un chat de la IA | **Factible.** Es el flujo mejor resuelto de la bandeja. | Dos controles para el mismo estado y "Asignar" como concepto aparte (CG-13). Sin confirmación al cambiar de modo (CG-14). |
| **T3** Aprobar o editar un borrador | **Parcial.** Se puede aprobar o rechazar. No se puede editar. | No hay "Editar" en el borrador (CG-10). El borrador pendiente aparece en rojo (CG-23). El motivo de la aprobación no se muestra (CG-11). |
| **T4** Recuperarse de un envío fallido | **Factible** para "Fallido". **Roto** para "Desconocido". | "Comprobar estado" dispara un reenvío que el servidor rechaza, y el error se descarta (CG-01, CG-09). |
| **T5** Cmd+K, buscar cliente y mover etapa | **Parcial.** La paleta funciona. El criterio pide hacerlo "en el panel de contexto". | El panel de contexto solo muestra la etapa (`context-panel.tsx:38`). No hay control para cambiarla (CG-24). |
| **T6** Crear cotización | **Imposible.** La función no existe. | No hay UI de cotización. `strings.quote` está definido y no se usa (CG-12). |
| **T7** Entender por qué escaló la IA | **Imposible.** La función no existe. | No hay motivo de escalado en UI. `strings.ai.escalated` y `strings.ai.reason` no se usan (CG-11). |

---

## Hallazgos

**Escala de severidad (Nielsen, 1-4):** 4 = catastrófico, bloquea la tarea o daña la confianza; 3 = mayor; 2 = menor; 1 = cosmético.
**Esfuerzo:** S (< 1 día), M (1-3 días), L (> 3 días).
**Principios:** Nielsen (N1-N10), Sweller (carga extraña, intrínseca, germana), Krug, WCAG 2.2 en lo cognitivo.
**Relación con auditoría previa:** Sí = ya estaba listado; Parcial = el punto general sí, este detalle no; No = nuevo.

| ID | Hallazgo | Evidencia (archivo:línea) | Principio violado | Sev | Esf. | Mejora y criterio de aceptación | Previa |
|---|---|---|---|---|---|---|---|
| CG-01 | "Comprobar estado" en un mensaje "Desconocido" llama al endpoint de reintento, que solo acepta "Fallido". El botón nunca comprueba nada. | `conversation-view.tsx:293-297`; `inbox-mock-page.tsx:121-123`; `packages/core/src/use-cases/messaging.ts:548-553`; `strings.ts:114` | N1 (estado del sistema), N9 (recuperar errores). Sweller: carga extraña, el modelo "comprobar" no coincide con la acción | 4 | M | Crear una consulta de estado real del envío o cambiar el texto a "No sabemos si llegó. No lo reenvíes sin comprobarlo en tu teléfono". Criterio: pulsar el botón en un mensaje "Desconocido" nunca produce un error silencioso; el test con `route` 409 muestra el mensaje. | Parcial |
| CG-02 | No hay forma de dar de alta a un operador ni de recuperar contraseña. El rol `operador` existe, pero ningún flujo lo crea. | `api/auth/register/route.ts:10-11` ("No hay invitaciones todavía"); `lib/auth/policy.ts:26-28`; `acceso/login-form.tsx` (sin enlace de recuperación) | N3 (control y libertad), N10 (ayuda). Barrera de acceso: bloquea a la población objetivo | 4 | L | Invitación por correo con enlace de un solo uso que lleva a `/acceso` con la bandeja, y enlace "¿Olvidaste tu contraseña?". Criterio: el propietario invita a un correo; el invitado entra y llega a `/inbox` sin pasar por Canales. | No |
| CG-03 | La cabecera de la bandeja muestra "Conectado" de forma fija. No refleja el estado de WhatsApp, del gateway ni del stream. | `three-column-inbox.tsx:147-154, 170-172`; `inbox-mock-page.tsx:23-28` (el estado inicial es `idle`) | N1 (visibilidad del estado). Modelo mental falso | 3 | S | El badge refleja el estado real o no aparece. Criterio: sin canal activo, la cabecera no dice "Conectado" (test con base sin canales). | No |
| CG-04 | Bandeja vacía sin siguiente paso. El novato no sabe que debe conectar un canal. | `three-column-inbox.tsx:244` (`EmptyState` sin `action`); `strings.ts:54-55` | N6 (reconocer frente a recordar), N10 | 3 | S | Si no hay canal conectado, mostrar "Conectar WhatsApp" con enlace a `/canales`. Criterio: el estado vacío tiene un botón primario cuando hay canal pendiente. | No |
| CG-05 | La lista de conversaciones está oculta en pantallas menores de 768 px y el botón de alternar lista no tiene efecto en móvil. No hay forma de elegir conversación. | `three-column-inbox.tsx:182-193, 199-202` (`hidden … md:flex`); el panel de contexto se oculta bajo 1280 px (`:285-287`) | N7 (flexibilidad), callejón sin salida | 3 (4 si se usa en móvil) | M | Selector de conversaciones a pantalla completa en móvil. Criterio: a 375 px se llega a cualquier conversación en 2 toques (test Playwright a 375 px). | No |
| CG-06 | Contactos, Catálogo y Proyectos están vacíos de forma fija aunque el CRM tenga datos. "Sin contactos" aparece en una página y la bandeja muestra contactos. El buscador no hace nada. | `contacts/page.tsx:32, 40`; `catalog/page.tsx:32, 40`; `projects/page.tsx:37, 45`; `strings.ts:403-404` | N4 (consistencia), Krug (no creer lo que se ve) | 3 | M | Conectar las tres listas al mismo servicio que usa la bandeja, y ocultar el buscador hasta que haga algo. Criterio: el recuento de `/contacts` coincide con el del panel CRM de Cmd+K. | Parcial |
| CG-07 | El catálogo está vacío y no tiene alta. El texto de la clave `catalog.new` no se usa. Además, ninguna pantalla de la bandeja muestra precios, aunque T1 exige responder con el precio. | `catalog/page.tsx:32`; `strings.ts:415, 417-418`; `three-column-inbox.tsx` (sin precios) | N6 (recordar), carga intrínseca mal repartida | 3 | M | Mostrar el precio del producto relacionado en el panel de contexto y añadir "Nuevo producto". Criterio: en T1, el participante encuentra el precio sin salir de la conversación. | No |
| CG-08 | "Solo plantillas disponibles" con la ventana cerrada, pero no existe ninguna función de plantillas. El texto promete una salida que no está. | `strings.ts:76-77`; `conversation-view.tsx:161-164`; búsqueda de "plantilla" sin resultados en componentes | N2 (lenguaje), N9 (ayudar a recuperar) | 3 | S | Cambiar el texto a la acción real: "El cliente tiene que escribir primero para que puedas responderle." Criterio: el texto no nombra funciones inexistentes (grep). | No |
| CG-09 | Las acciones que fallan no muestran nada. `mutate` descarta el error del servidor y recarga la bandeja. Lo mismo ocurre con asignar, cambiar modo y decidir un borrador. | `inbox-mock-page.tsx:35, 71-75, 136-139`; `api` responde con `useCaseError` (`api/inbox/messages/[id]/retry/route.ts:19`) | N9 (diagnosticar errores), N1 | 3 | S | Mostrar un aviso `role="alert"` con el mensaje del servidor cuando falla una mutación. Criterio: con un 409 simulado, aparece un texto no vacío en menos de 1 s. | No |
| CG-10 | El borrador de la IA solo tiene "Aprobar" y "Rechazar". No se puede editar, aunque T3 lo pide. | `conversation-view.tsx:259-270`; `strings.ts:103-108` (no hay clave de edición) | N3 (control), N7 (flexibilidad) | 3 | M | Botón "Editar" que abre el texto en un área editable y "Aprobar y enviar". Criterio: T3 se completa con edición en 4 clics o menos. | No |
| CG-11 | El motivo de la intervención de la IA nunca se muestra. Las claves `strings.ai.reason.*` y `strings.ai.escalated` están definidas y sin uso. | `strings.ts:155-162`; búsqueda de `strings.ai.` sin resultados en componentes; `context-panel.tsx` (sin motivo) | N1, modelo mental de la IA (Norman) | 3 | M | Mostrar debajo de cada mensaje o borrador de la IA una frase con el motivo, y en el panel de contexto "Escalado: motivo". Criterio: T7 se resuelve sin ayuda. | No |
| CG-12 | El guion T5, T6 y T7 describe funciones que no existen en la UI o no están donde dice el guion. | `guion-pruebas-T1-T7.md:21-23`; `strings.ts:164-173` (cotización sin uso); `context-panel.tsx:38` | Validez de la prueba (no es un principio de UI) | 3 | S | Revisar el guion antes de moderar. Criterio: cada tarea tiene un camino existente en la UI, confirmado por un recorrido de prueba. | No |
| CG-13 | "IA activa / Humano" y "Asignada a ti" son dos dimensiones distintas con cuatro controles en la cabecera. Nada explica cuál es cuál. | `conversation-view.tsx:92-109`; `strings.ts:67-74` (`automode` sin uso) | Sweller: carga extraña (dos modelos para una pantalla), N2 | 3 | S | Frase de estado bajo la cabecera: "La IA responde a los mensajes del cliente" o "Tú atiendes: la IA no responde". Explicar "Asignar" en el tooltip. Criterio: 4 de 5 participantes del examen explican la diferencia sin ayuda. | No |
| CG-14 | Cambiar de modo no pide confirmación ni da retroalimentación. Ctrl/Cmd+Shift+A lo cambia desde cualquier sitio. | `three-column-inbox.tsx:130-133`; `conversation-view.tsx:99-101` | N5 (prevención de errores), N1 | 3 | S | Aviso tras el cambio: "La IA volverá a responder" con botón "Deshacer" durante 5 s. Criterio: el cambio involuntario se revierte en un clic. | No |
| CG-15 | En modo "IA activa" el campo de texto sigue activo y no avisa de que la IA también puede responder. No he comprobado si el servidor lo bloquea. | `conversation-view.tsx:183-186` (solo se desactiva con la ventana cerrada) | N5 | 3 | S | Aviso en el campo cuando la IA está activa: "La IA está respondiendo. Pasa a humano para escribir." Criterio: el aviso aparece con modo IA; verificar en servidor la regla de envío. | No |
| CG-16 | El comando de reanudación ("Ver comando de arranque", "Gateway no detectado") no incluye código de vinculación. En un equipo sin `gateway.json` falla por variables requeridas. | `canales/pairing-code.ts:66`; `whatsapp-wizard.tsx:196` y bloque `details` del paso "done"; `apps/gateway-baileys/src/config.ts:140-148` (`requiredSetting` lanza "Variable de entorno requerida: APP_URL") | N9 (diagnosticar), carga germana (se muestra un comando que no sirve en ese caso) | 3 | M | Mostrar el comando de reanudación solo si hay configuración guardada en ese equipo. Si no, mostrar "Genera un comando nuevo". Criterio: en un equipo nuevo, el usuario nunca recibe el comando que falla. (Inferido del código, no probado.) | Parcial |
| CG-17 | El lanzador y el gateway no se explican entre sí. El lanzador termina hablando de Ctrl+C, y el paso 1 de WhatsApp pide otra terminal en "la carpeta del proyecto". | `multichatgateway.sh:313-315` (solo Ctrl+C); `strings.ts:334`; `multichatgateway.sh:22, 281` (APP_URL en localhost:50298) | N6, carga germana (dos mecanismos), Sweller: efecto de atención dividida | 3 | S | El lanzador imprime: "Deja esta ventana abierta. WhatsApp se conecta a través de esta app." y el paso 1 dice "Deja abierta la ventana de MultiChat Gateway". Criterio: el texto del paso 1 nombra la ventana del lanzador. Un paso menos en T0. | Sí (Paso 1, parcial) |
| CG-18 | Los errores del lanzador están en jerga y apuntan a un log que el novato no va a leer. | `multichatgateway.sh:212` ("No encuentro 'setsid'"), `:243`, `:250`, `:271`, `:293` ("pnpm dev"), `:295-296`; `multichatgateway.desktop` (`Terminal=true`) | N9 (diagnosticar y recuperar), N2 | 3 | M | Cada error: qué pasó y qué hacer en una frase, sin nombres de herramientas salvo "instala pnpm". Criterio: revisión de los 6 mensajes con la regla; ninguno exige abrir el log. | No |
| CG-19 | "¿No tienes cuenta? Crea una cuenta" aparece siempre. Tras el primer uso el enlace lleva a un aviso de "ya hay organización". El comentario del componente dice que el registro público está deshabilitado. | `acceso/login-form.tsx:48` (comentario), `:160-165` (enlace); `registro/page.tsx:12-13`; `acceso/page.tsx:53-54` | N4 (consistencia), N3. WCAG 3.2.4 (identificación consistente) | 3 | S | Ocultar el enlace cuando existe organización (o quitarlo). Criterio: en una base con organización, el login no muestra "Crea una cuenta". | No |
| CG-20 | El menú de cuenta es un avatar genérico sin nombre ni rol, y "Cerrar sesión" está deshabilitado. En un equipo compartido no se sabe quién está dentro ni cómo salir. | `layout-shell.tsx:129-147` (avatar sin nombre), `:144` (deshabilitado); `strings.ts:20-24` | N1 (quién soy y dónde estoy), N3 | 3 | S | Mostrar nombre, rol y "Cerrar sesión" activo. Criterio: el menú muestra el nombre del usuario de la sesión y cerrar sesión lleva a `/acceso`. (Plan 0.2 pendiente.) | Sí (cerrar sesión). Nombre y rol: No |
| CG-21 | Vocabulario fragmentado: "organización" en el registro, "instancia" en Ajustes, "agencia" en Ajustes y como nombre de la app ("Agency Core"), "equipo" en el acceso y en el registro. "Canal" en Canales y "fuente" en Fuentes para la misma cosa. Nadie define "gateway". | `strings.ts:14 (Agency Core), 273, 447, 502-503, 533-534, 655-657, 667`; `strings.ts:307` | N2 (lenguaje del usuario), Sweller: carga extraña | 3 | S | Glosario de 8 términos y un único término por concepto (organización, canal, fuente, gateway). Criterio: grep de cada término alternativo en `strings.ts` con resultado 0 (ver métricas). | Sí (conceptos solapados) |
| CG-22 | El botón de adjuntar está activo y solo muestra "todavía no está disponible". | `conversation-view.tsx:166-177` (clic en `:170`); `strings.ts:101, 121` | N4, N5 (un control que no hace nada invita a probarlo) | 2 | S | Ocultar el botón o deshabilitarlo con motivo visible. Criterio: no hay botones cuyo único efecto sea un aviso. | Parcial (plan 0.1) |
| CG-23 | El borrador pendiente se muestra en rojo (`text-destructive`), el color de los errores. "Pendiente" no es un fallo. | `conversation-view.tsx:260` (y `:113` para la alerta de conflicto) | N2 (correspondencia con el mundo real), uso semántico del color | 2 | S | Usar `warning` o `info` para pendiente y reservar `destructive` para fallos. Criterio: en el borrador pendiente no hay clase `text-destructive`. | No |
| CG-24 | El panel de contexto muestra la etapa pero no permite cambiarla. Solo se cambia desde Cmd+K. | `context-panel.tsx:38-39` (fila de lectura); `command-palette.tsx:106-109` | N7 (flexibilidad), Krug (lo que parece editable debe editarse) | 2 | S | Botón "Cambiar etapa" en el panel que llama a la misma acción. Criterio: T5 se completa por ambas rutas. | No |
| CG-25 | No hay filtros por segmento ni por estado. El buscador solo mira el nombre y el texto de la última vista previa. | `three-column-inbox.tsx:111-116`; `strings.ts:61-66` (Todas, Leads, En curso…) sin uso como pestañas | N7, Krug | 2 | M | Chips de segmento con contador. Criterio: T1 se encuentra un lead con un clic de filtro. | No |
| CG-26 | El control de asignar aparece solo con el ratón encima o cuando la conversación está activa. No se ve con el teclado y el icono "+" no dice qué hace. | `conversation-list.tsx:49, 114-126` | N6, WCAG 2.1.1 (teclado) y 2.4.7 (foco visible) | 2 | S | Control siempre visible, con texto "Asignar" o accesible desde el foco. Criterio: con Tab se llega al control y su nombre accesible es "Asignar a mí". | No |
| CG-27 | Estados de envío, tiempos y etiquetas en 10 px. Son los datos que más se consultan. | `conversation-view.tsx:93, 96, 282, 287-288, 296, 303`; 14 usos de `text-[10px]` en `components/inbox` | Legibilidad (WCAG 1.4.4 en espíritu), N8 | 2 | S | Estados y tiempos en `text-xs` como mínimo. Criterio: ningún estado de envío usa `text-[10px]`. | No |
| CG-28 | En Fuentes, la fila muestra el estado del gateway y no "Activo". El criterio de T0 espera "Activo". | `sources/page.tsx:112-118` | N4 (consistencia), guion T0 | 2 | S | Una sola etiqueta de estado por canal, con la misma terminología que T0. Criterio: el texto del criterio de T0 aparece tal cual en la fila. | No |
| CG-29 | La tarjeta de Cloud API muestra "Conectado" cuando existe un canal, aunque la función está "Próximamente". El formulario de Cloud API no se usa. | `canales/page.tsx:118-120` (usa `baileys.status.online`), `:124-130`; `canales/forms.tsx:30-84` (`CloudApiForm`, sin uso) | N1 (estado falso) | 2 | S | Con canal Cloud, usar un estado propio; sin canal, "Próximamente". Criterio: no aparece "Conectado" en la tarjeta de Cloud API. | No |
| CG-30 | Un operador que escribe la URL de Canales, Fuentes o Ajustes vuelve a la bandeja sin ningún aviso. En `/settings`, la redirección pasa por `/acceso`, que a su vez lleva a `/inbox`. | `canales/page.tsx:33`; `sources/page.tsx:38`; `settings/page.tsx:26-27`; `acceso/page.tsx:50` | N1, N9 (sin mensaje de permiso). Ya hay texto de permiso para IA (`strings.aiSettings.noPermission`) | 2 | S | Aviso "No tienes permiso para esta sección. Pídele acceso a un administrador." en la bandeja. Criterio: un operador que pide `/sources` ve el aviso. | Parcial (permiso sí) |
| CG-31 | Mensajes de error sin acción y con soporte inexistente: "comunica este código a soporte" (no hay canal de soporte), "Revísalas en el canal" (no dice dónde) y "No se pudo crear la cuenta." (sin siguiente paso). | `strings.ts:653, 483, 664` | N9, WCAG 3.3.3 (sugerencia ante error) | 2 | S | Cada error dice qué hacer en una frase. Criterio: ningún error de `strings.ts` remite a "soporte" sin un enlace o contacto real. | No |
| CG-32 | Referencias internas visibles al usuario: rutas de documentación, comandos de desarrollo y nombres de planes. | `strings.ts:674` ("docs/06 paso 1"), `:683` ("docs/decisions/e6-jobs-realtime.md §9"), `:676` ("pnpm setup:keys"), `:570` ("pnpm setup:instance en la terminal"), `:553` ("ola 2"); `ajustes/ia/profiles.ts:8` ("docs/decisions/e9-motor-ia.md") | N2, relevancia: el novato no puede actuar sobre ellas | 3 | S | Mover las referencias a comentarios o a documentación de despliegue. Criterio: grep de `docs/` y `pnpm ` en `strings.ts` con resultado 0. | Parcial (jerga) |
| CG-33 | La pantalla de instalación habla de Vercel, Neon, Inngest y Ably a un novato. Se alcanza con un estado "owner_created" y pide `SETUP_TOKEN`, que el lanzador nunca genera. | `strings.ts:522, 542, 677-688`; `acceso/auth-errors.ts:74-81` (enlace "Ir a la instalación") | Carga extraña y germana (información sin relación con la tarea) | 2 | M | Mostrar solo los pasos de la instalación local; el resto va a la documentación de despliegue. Criterio: `/setup` en modo live no menciona proveedores externos. | Parcial (jerga) |
| CG-34 | Los errores de registro se concatenan en una sola alerta ("…, …") y no se asocian a su campo. El acceso sí lo hace. | `registro-form.tsx:99-104`; `api/auth/register/route.ts:26` (`join(", ")`) | N9, WCAG 3.3.1 (identificación del error) | 2 | S | Mapear los errores a cada campo como en `login-form.tsx`. Criterio: un correo inválido muestra el error bajo el campo y lo anuncia `aria-describedby`. | No |
| CG-35 | El indicador de ventana cerrada en la lista es un punto de 6 px con texto solo en `aria-label` y `title`. | `conversation-list.tsx:129-135` | N6, N1 | 2 | S | Texto visible "Ventana cerrada" en la fila. Criterio: la fila muestra el texto cuando `windowStatus === "closed"`. | No |
| CG-36 | El grupo "Configurar" aparece para el operador con un único ítem ("Catálogo"). El examen QA (NAV-02) espera que el grupo no aparezca. | `layout-shell.tsx:64-72` y `visibleGroups` (`:82`); `examen-qa.md:118` | N4, N8 (minimalismo) | 1 | S | Mover "Catálogo" al grupo "Operar" o no mostrar grupos con un único ítem. Criterio: el operador ve un único grupo o el grupo "Configurar" no aparece. | Sí (NAV-02 del examen) |
| CG-37 | Títulos duplicados: el `h1` de la página y el `CardTitle` con el mismo texto. | `contacts/page.tsx` (`PageHeader` y `CardTitle` "Contactos"); `catalog/page.tsx`; `projects/page.tsx`; `sources/page.tsx:61, 88` ("Fuentes") | Germana (redundancia de Sweller) | 1 | S | Quitar el `CardTitle` repetido. Criterio: el texto de título aparece una vez por página. | No |
| CG-38 | La frase de atajos del pie de la paleta es densa y mezcla símbolos. | `strings.ts:189-190` | Carga extraña, N8 | 1 | S | Lista de atajos con una línea por atajo. Criterio: cada atajo ocupa una línea y tiene acción descrita. | No |
| CG-39 | "Sincronizar todo" aparece deshabilitado sin explicación cuando no hay canales. | `sources/page.tsx:63`; `sources/sync-controls.tsx:56` | N1, N10 | 1 | S | Texto junto al botón: "Conecta un canal para sincronizar." Criterio: el botón deshabilitado tiene motivo visible. | No |

### Recuento por severidad

| Severidad | Hallazgos | IDs |
|---|---|---|
| 4 | 2 | CG-01, CG-02 |
| 3 | 19 | CG-03 a CG-21 |
| 2 | 14 | CG-22 a CG-35 |
| 1 | 4 | CG-36 a CG-39 |

---

## Carga cognitiva

### Clasificación

- **Carga extraña** (vocabulario y modelo mental que el usuario no trae): CG-03, CG-13, CG-16, CG-17, CG-18, CG-21, CG-28, CG-29, CG-31, CG-32, CG-33, CG-38. Son los problemas más numerosos. Se resuelven con copy y un glosario, y con un modelo de estado único.
- **Carga intrínseca** (la complejidad propia de la tarea): vincular un teléfono por QR (paso 5), la ventana de 24 h de WhatsApp, la aprobación de borradores por la IA y el historial parcial. No conviene eliminarla, sino repartirla: guiarla paso a paso y explicar la regla en el momento en que aparece.
- **Carga germana** (lo que el diseño añade sin necesidad): doble arranque (launcher y gateway), títulos repetidos (CG-37), "Próximamente" con campos de búsqueda activos (CG-06), tres indicadores de "conectado" (CG-03, CG-28, CG-29), dos controles para el modo de la IA (CG-13), el comando de reanudación que no sirve en un equipo nuevo (CG-16), el grupo "Configurar" con un solo ítem (CG-36) y el texto de 10 px (CG-27).

### Top 5 por impacto

1. **Barrera de acceso para operadores** (CG-02, con CG-30 y CG-19). Bloquea T0 a T7 para la población a la que va dirigido. No es carga cognitiva en sentido estricto, pero es el primer obstáculo.
2. **Dos arranques y una terminal** (CG-16, CG-17, CG-18). Es el cuello de botella de T0 y mezcla carga extraña (`pnpm --filter`, "carpeta del proyecto") con germana (dos mecanismos).
3. **Vocabulario sin glosario y con sinónimos** (CG-21, CG-32, CG-33). Cada pantalla obliga a adivinar si "organización", "instancia" y "equipo" son lo mismo.
4. **Estados que mienten o no responden** (CG-01, CG-03, CG-09, CG-29). Rompen el modelo mental del novato: el botón dice "comprobar" y no comprueba, y la cabecera dice "Conectado" sin estar conectado. Es el caso más grave de confianza.
5. **Modo de la IA sin explicar y motivo oculto** (CG-11, CG-13, CG-14, CG-15). Afecta a T2, T3 y T7, y es donde un error del operador puede enviar algo al cliente.

---

## Lo que funciona

No conviene romperlo en el rediseño.

- **Asistente de WhatsApp en tres pasos** (`canales/whatsapp-wizard.tsx:47-73`). El indicador de paso usa `aria-current` y texto, no solo color. "Actualizar QR" es la acción primaria cuando el QR caduca.
- **Errores de acceso con título, texto y acción** (`acceso/auth-errors.ts`). El 401 no revela si la cuenta existe. El foco va al campo con error (`login-form.tsx:73-75`) y tras un 401 se borra solo la contraseña (`:92-95`).
- **Primer uso sin pasos de más.** La raíz lleva al formulario sin pantallas intermedias (`page.tsx:19-22`, `first-use.ts`). El lanzador no pide datos en la terminal (`multichatgateway.sh:13`).
- **Estados de envío explícitos.** "Fallido" muestra la razón y el botón "Reintentar" (`conversation-view.tsx:285-292`). Si la red cae a mitad del envío, se muestra "Desconocido" en vez de dejarlo en "Enviando" (`inbox-mock-page.tsx:108-119`). Es honesto con el usuario.
- **Conflicto de modo explicado** (`conversation-view.tsx:112-122`). Tiene título, texto y botón para descartar.
- **Estado por fila en la lista** (`conversation-list.tsx:108-113`). Se ve de un vistazo si la IA o el operador llevan la conversación.
- **Cmd+K bien planteada** (`command-palette.tsx`). La búsqueda empieza con dos letras, tiene antirrebote, muestra un error con reintento y tiene un "Volver" al cambiar de etapa.
- **Ventana cerrada prevenida.** El campo queda deshabilitado con el motivo visible (`conversation-view.tsx:161-164, 183`).
- **Sincronización automática al abrir** (`components/sync/auto-sync-on-open.tsx`). Un indicador discreto, sin pasos manuales para el caso normal.
- **Mensajes de privacidad coherentes.** "Se cifra y no se vuelve a mostrar" aparece igual en canales y secretos (`strings.ts:287, 514`). El lanzador genera las claves sin mostrarlas y deja `.env.local` con permisos 600 (`multichatgateway.sh:222-238`).
- **Historial parcial explicado** (`strings.ts:237`). La frase dice por qué falta historial ("WhatsApp entrega solo lo que tiene tu teléfono").
- **Panel de historial plegado por defecto** (`history-import-panel.tsx:171`).
- **Contraste verificado en pruebas.** `a11y-contrast.test.ts` comprueba los tokens de éxito, aviso e información.
- **Tuteo consistente** en la mayoría de cadenas.

---

## Métricas automatizables

Las líneas base se midieron con `grep` en el árbol actual. El objetivo es llegar a 0 o cumplir el criterio.

| ID | Métrica | Comando o prueba | Base actual | Objetivo |
|---|---|---|---|---|
| M-01 | Jerga técnica visible en strings | `grep -nE "SETUP_TOKEN\|Baileys\|Vercel\|Neon\|Inngest\|Ably\|Verify token\|Access token\|App Secret\|docs/\|pnpm \|setup:\|ola 2" apps/web/src/lib/strings.ts` | **25 líneas** | 0 fuera de una lista blanca justificada |
| M-02 | Rutas de documentación en la UI | `grep -rn "docs/" apps/web/src/lib/strings.ts apps/web/src/app/ajustes/ia/profiles.ts` | **4 líneas** | 0 |
| M-03 | Texto de 10 px en estados de la bandeja | `grep -rn "text-\[10px\]" apps/web/src/components/inbox` | **14 usos** | 0 en estados y tiempos |
| M-04 | Controles cuyo único efecto es un aviso | `grep -rn "setNotice(strings" apps/web/src/components/inbox` | **1** (adjuntar) | 0 |
| M-05 | Elementos deshabilitados en la navegación de cuenta | `grep -n "disabled>" apps/web/src/app/layout-shell.tsx` | **1** ("Cerrar sesión") | 0 |
| M-06 | Estados vacíos de lista sin acción cuando hay un siguiente paso | `grep -n "<EmptyState" apps/web/src/components/inbox/three-column-inbox.tsx` y revisar `action` | **2 de 2 sin `action`** | Todos los que tienen siguiente paso con `action` |
| M-07 | Claves de `strings.ts` sin uso | Script que recorre las claves y cuenta referencias en `apps/web/src`. Ejemplos confirmados con grep: `strings.ai.*` y `strings.quote.*` sin uso, `inbox.all`, `inbox.automode`, `inbox.newConversation`, `contacts.new`, `catalog.new`, `projects.new`, `conversation.draftSaved` | Sin medir el total. Los ejemplos confirmados ya suman más de 10 | 0, o marcadas como planificadas con un comentario |
| M-08 | Términos alternativos para el mismo concepto | `grep -rn "instancia\|agencia\|equipo" apps/web/src/lib/strings.ts` según el glosario | **varios** | Un término por concepto |
| M-09 | Aviso ante mutación fallida | Playwright: interceptar la mutación con 409 y comprobar `role="alert"` con texto no vacío | No existe test | Pasa en asignar, modo, borrador, reintento |
| M-10 | Comprobar estado en un mensaje "Desconocido" | Playwright: mensaje "Desconocido" y pulsar el botón; no debe producir un error silencioso | Falla hoy | Pasa, o el texto cambia |
| M-11 | Lista usable a 375 px | Playwright a 375 px: `getByTestId("conversation-list")` visible y una conversación abrible en 2 toques | Falla hoy | Pasa |
| M-12 | Enlace "Crea una cuenta" con organización existente | Playwright con base con organización: el login no muestra el enlace | Falla hoy | No aparece |
| M-13 | Foco y nombre del control de asignar | Playwright: Tab hasta el control, nombre accesible "Asignar a mí" | Falla hoy (solo visible con hover) | Pasa |
| M-14 | Clics y tiempo hasta el primer mensaje (propietario) | Playwright con el flujo de T0 y T1, contando clics y tiempos desde `/registro` | No medido | Informe en cada ejecución |
| M-15 | Coherencia del guion con la UI | Para cada tarea del guion, un test que recorra la ruta descrita | T6, T7 y T3 fallan | Las 8 tareas tienen un camino ejecutable |
| M-16 | Textos de error con acción | Revisión de cadenas de error: cada una debe tener verbo de acción o un enlace | Varias sin acción (CG-31) | Todas |

---

## Tareas de comprensión para el examen QA

Se proponen como tarea moderada o como cuestionario de comprensión de 1 minuto. Criterio general: lo supera un participante si da la respuesta esperada sin ayuda.

| ID | Tarea (lo que se muestra) | Pregunta | Respuesta esperada | Criterio de superación |
|---|---|---|---|---|
| COM-01 | Conversación con "IA activa" | "¿Qué significa IA activa y qué pasa si escribes tú?" | La IA responde al cliente; si escribes, la IA sigue activa salvo que pases a humano | 80% sin ayuda (hoy no se cumple, CG-15) |
| COM-02 | Conversación con "Humano" | "¿Quién responde al cliente ahora?" | La persona, no la IA | 90% |
| COM-03 | Cabecera de la conversación | "¿Qué diferencia hay entre Asignar a mí y Pasar a humano?" | Asignar indica quién lleva la conversación; el modo indica si responde la IA | 80% (CG-13) |
| COM-04 | Mensaje "Desconocido" | "Pulsa en Comprobar estado. ¿Qué crees que ha pasado?" | Se comprueba si el mensaje llegó; no lo reenvíes sin mirar | 80% (CG-01) |
| COM-05 | Ventana cerrada | "¿Qué puedes hacer ahora para responder?" | Esperar a que el cliente escriba (o la respuesta que defina el producto) | 80% (CG-08) |
| COM-06 | QR caducado en el asistente | "El QR ha caducado. ¿Qué pulsas?" | Actualizar QR | 90% |
| COM-07 | Canales y Fuentes para un operador | "Quieres conectar WhatsApp y no lo encuentras. ¿Qué haces?" | Pedir acceso a un administrador (la respuesta actual no existe en la UI) | Medir el tiempo y el abandono (CG-02, CG-30) |
| COM-08 | Borrador pendiente | "¿Qué harías antes de que se envíe?" | Revisarlo, y editarlo o aprobarlo | 80% (CG-10) |
| COM-09 | Motivo de la IA | "¿Por qué la IA ha pasado esta conversación a un humano?" | El motivo indicado en la conversación | 80% (CG-11) |
| COM-10 | Vocabulario | "¿Qué es la organización? ¿Es lo mismo que la instancia o la agencia?" | Una sola respuesta: la organización es el equipo que usa la app | 80% (CG-21) |

---

## Recomendaciones priorizadas

Las fases van por orden de impacto sobre T0 a T4, que son las tareas críticas del guion.

### Fase 1: quitar mentiras y callejones (antes de moderar)

1. **Arreglar "Comprobar estado"** (CG-01). Si no hay consulta real del estado, cambia el texto y el comportamiento. Criterio: M-10.
2. **Mostrar los errores de las mutaciones** (CG-09). Criterio: M-09.
3. **Quitar o corregir el enlace "Crea una cuenta"** (CG-19). Criterio: M-12.
4. **Cabecera honesta** (CG-03) y **Cloud API sin "Conectado"** (CG-29). Criterio: no aparece ningún estado que el sistema no pueda confirmar.
5. **Revisar el guion** (CG-12). Quita o marca como "no disponible" T6 y T7, y ajusta T5 y T3. Criterio: M-15.

### Fase 2: que un novato pueda llegar (L)

6. **Dar de alta operadores y recuperar contraseña** (CG-02). Es lo que más bloquea. Requiere decisión de producto antes de diseñar. Criterio: el invitado llega a `/inbox`.
7. **Un solo arranque** (CG-16, CG-17). El lanzador imprime la URL y explica que WhatsApp depende de esa ventana. El paso 1 dice "Deja abierta la ventana de MultiChat Gateway". El comando de reanudación solo aparece cuando puede funcionar. Criterio: T0 sin terminal adicional, o con el comando visible solo cuando funciona.
8. **Mensajes del lanzador con acción** (CG-18). Criterio: revisión de los seis mensajes.

### Fase 3: entender lo que se ve

9. **Glosario de 8 términos y un solo nombre por concepto** (CG-21, CG-32, CG-33). Criterio: M-01, M-02 y M-08.
10. **Estado de la IA y modo explicados** (CG-13, CG-14, CG-15). Frase de estado, aviso al cambiar de modo y aviso en el campo con la IA activa. Criterio: COM-01 y COM-03 superadas.
11. **Motivo de la IA visible** (CG-11). Criterio: COM-09 superada.
12. **Editar borradores** (CG-10). Criterio: T3 completable.

### Fase 4: datos reales y estados vacíos con siguiente paso

13. **Listas conectadas a datos reales** (CG-06, CG-07). Criterio: M-07 en las páginas de lista.
14. **Estado vacío de la bandeja con acción** (CG-04). Criterio: M-06.
15. **Precio visible desde la conversación** (CG-07). Criterio: T1 completable.
16. **Texto de ventana cerrada honesto** (CG-08). Criterio: COM-05 superada.

### Fase 5: móvil y accesibilidad de controles

17. **Lista usable en móvil** (CG-05). Criterio: M-11.
18. **Asignar visible y con foco** (CG-26) y **ventana cerrada con texto** (CG-35). Criterio: M-13.
19. **Filtros por segmento** (CG-25) y **cambiar etapa en el panel** (CG-24). Criterio: T1 y T5 por ambas rutas.

### Fase 6: limpieza de germana

20. **Estados y tiempos a 12 px o más** (CG-27), **borrador pendiente en tono de aviso** (CG-23), **errores de registro por campo** (CG-34). Criterio: M-03 y revisión visual.
21. **Quitar lo que no hace nada**: adjuntar (CG-22), buscador de Contactos y Proyectos sin función (CG-06), títulos repetidos (CG-37), grupo con un solo ítem (CG-36), "Sincronizar todo" sin explicación (CG-39). Criterio: M-04 y M-05.
22. **Menú de cuenta con identidad y cierre de sesión** (CG-20). Criterio: nombre, rol y "Cerrar sesión" activo.
23. **Aviso de permiso para operadores** (CG-30). Criterio: un operador que escribe `/sources` ve un aviso y no una redirección muda.

### Esfuerzo total aproximado

- Fase 1: 3-5 días.
- Fase 2: 1-2 semanas (depende de CG-02, que es una decisión de producto).
- Fases 3 a 6: 2-3 semanas.

---

*Fin del diagnóstico. Las recomendaciones que se refieren a decisiones de producto (CG-02, CG-12, COM-07) deben confirmarlas el equipo antes de implementarlas.*
