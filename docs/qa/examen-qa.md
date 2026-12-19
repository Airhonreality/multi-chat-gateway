# Examen QA: MultiChat Gateway

Plan de examen de calidad para la app de mensajería multicanal: lanzador local, credenciales, acceso, instalación, canales de WhatsApp, fuentes, bandeja, navegación por rol, accesibilidad, responsive, seguridad y regresión visual.

## Cómo leer este plan

**Prioridades**

- **P0**: bloquea el uso o la seguridad. Si falla, no se entrega.
- **P1**: funcionalidad principal o riesgo serio. Si falla, se corrige antes de la siguiente entrega.
- **P2**: calidad y experiencia importante. Se planifica.
- **P3**: pulido o caso límite.

**Automatizado**

- **Sí (Playwright)**: spec de navegador en `apps/web/tests/e2e/`.
- **Sí (unit)**: test de Vitest en `apps/web/src/**/*.test.ts`.
- **Sí (existente)**: ya cubierto por un spec del repositorio; se referencia, no se duplica.
- **No**: manual. El motivo va en la columna de notas.

**Servidores E2E.** Los puertos base son 3000-3011. Con `E2E_PORT_OFFSET` se desplazan todos. Para esta ejecución se usa 100, así que la base es 3100. Tu `pnpm --filter web dev` del 3000 no se toca.

## 1. Lanzador (`scripts/launcher/`)

| ID | Precondición | Pasos | Resultado esperado | Prio | Automatizado | Notas |
|---|---|---|---|---|---|---|
| LAU-01 | Sin `apps/web/.env.local` ni base local | Ejecutar el lanzador sin entrada | No pide correo, contraseña ni nada más en la terminal. Prepara la base con la instalación `pending` | P0 | Sí (unit) | `MCG_NO_BROWSER`, `MCG_NO_WAIT`, `MCG_STOP_AFTER=base` |
| LAU-02 | Sin `apps/web/.env.local` | Ejecutar el lanzador | No genera `SETUP_TOKEN` | P0 | Sí (unit) | |
| LAU-03 | Instalación a medias (`owner_created`) | Ejecutar el lanzador | Cierra la instalación sin pedir datos | P1 | Sí (unit) | Herencia de versiones anteriores |
| LAU-04 | Base con `pending` | Ejecutar el lanzador | No falla: el primer uso es en el navegador | P0 | Sí (unit) | |
| LAU-05 | Instalación completa (`completed`) | Segunda ejecución | No pide nada | P0 | Sí (unit) | |
| LAU-06 | Puerto 50298 ocupado por otra aplicación HTTP | Ejecutar el lanzador | Aviso claro de que el puerto lo usa otra cosa. No abre el navegador ni dice "ya está en marcha" | P1 | Sí (unit) | Detectado como fallo, ver bugs |
| LAU-07 | App del lanzador ya en marcha (PID vivo y responde) | Ejecutar de nuevo | Abre el navegador sin arrancar otra instancia | P0 | Sí (unit) | Servidor simulado en grupo propio |
| LAU-08 | App del lanzador en marcha | `--stop` | Detiene el grupo de procesos y borra el PID file | P1 | Sí (unit) | |
| LAU-09 | Lanzador ejecutado con datos | Revisar `app.log` | No contiene valores de claves, correo ni contraseña | P0 | Sí (unit) | |
| LAU-10 | Lanzador ejecutado | Revisar permisos | `.env.local` en 600 y directorio de estado en 700 | P0 | Sí (unit) | |
| LAU-11 | `--status` y `--stop` sin app | Ejecutar ambos | Mensajes correctos, sin error ni efectos | P2 | Sí (unit) | |
| LAU-12 | Escritorio gráfico | Doble clic en el acceso directo | Abre el navegador en `/`, que lleva a `/registro` en el primer uso | P2 | No | Requiere escritorio con `xdg-open` y entorno gráfico |
| LAU-13 | App en marcha desde el lanzador | Ctrl+C en la ventana | Para la app sin procesos huérfanos | P2 | No | Requiere terminal interactiva; la señal INT se prueba solo a medias |

## 2. Credenciales

| ID | Precondición | Pasos | Resultado esperado | Prio | Automatizado | Notas |
|---|---|---|---|---|---|---|
| CRE-01 | Servidor `livePg` con base migrada y limpia | Entrar con `admin@local` / `admin12345678` | 401 con el mensaje de credenciales. No hay usuario `admin@local` en la base | P0 | Sí (Playwright) | Requiere `DATABASE_URL` |
| CRE-02 | Repositorio | Buscar la cadena `admin12345678` en código fuente | No aparece en `apps/web/src`, `packages` ni `scripts` | P0 | Sí (unit) | Escaneo estático |
| CRE-03 | Primer uso sin organización | Entrar en `/` y en `/acceso` con la base vacía | Redirige a `/registro`. Ningún usuario hasta que se crea la organización en el navegador | P0 | Sí (Playwright) | `setup-wizard.spec.ts` |
| CRE-04 | Organización ya creada | Abrir `/registro` y enviar `POST /api/auth/register` | `/registro` redirige a `/acceso` con "Ya hay una organización en este equipo. Entra con tu correo."; la API responde 409 y no crea filas | P0 | Sí (Playwright y unit) | `setup-wizard.spec.ts`, `first-use.test.ts` |

## 3. Login (`/acceso`)

| ID | Precondición | Pasos | Resultado esperado | Prio | Automatizado | Notas |
|---|---|---|---|---|---|---|
| LOG-01 | Servidor base | Contraseña incorrecta (respuesta 401 simulada) | Alerta con título "No se pudo entrar" y texto no vacío | P0 | Sí (Playwright) | Respuesta simulada con `route` |
| LOG-02 | `livePg` con un usuario real | Contraseña incorrecta, y después correo inexistente | Mismo texto en los dos casos | P0 | Sí (Playwright) | Backend real de Better Auth |
| LOG-03 | Servidor base | Respuesta 429 | Título "Demasiados intentos" con texto | P0 | Sí (Playwright) | |
| LOG-04 | Servidor base | Respuesta 403 | Título "Cuenta bloqueada" con texto | P1 | Sí (Playwright) | |
| LOG-05 | Servidor base | La petición falla (sin red) | "Sin conexión" con texto | P0 | Sí (Playwright) | `route.abort()` |
| LOG-06 | Servidor base | 503 con `reason: database` | "Base de datos no disponible" y código `DATABASE_UNAVAILABLE` | P0 | Sí (Playwright) | |
| LOG-07 | Servidor base | 503 con `reason: not_configured` | "Acceso no disponible" y código `AUTH_NOT_CONFIGURED` | P1 | Sí (Playwright) | |
| LOG-08 | Servidor base | 500 con cuerpo que incluye un stack | "Error inesperado" y código corto. El stack no aparece en la página | P1 | Sí (Playwright) | |
| LOG-09 | Instalación pendiente | Abrir `/acceso` | Aviso neutral con enlace a `/setup` | P1 | Sí (unit) | Solo el enlace; el banner requiere instalación pendiente real, que choca con los specs de `/setup` |
| LOG-10 | Servidor base | Abrir `/acceso?motivo=caducada` | Aviso neutral "sesión caducada" con texto | P1 | Sí (Playwright) | |
| LOG-11 | Servidor base | Enviar con el correo vacío; después un 401 | Foco en el primer campo con error; tras el 401, foco en la contraseña | P0 | Sí (Playwright) | |
| LOG-12 | Servidor base | Tras un 401 | El correo se conserva y la contraseña se borra | P0 | Sí (Playwright) | |
| LOG-13 | Servidor base | Doble clic en "Entrar" con la respuesta retenida | Botón deshabilitado con "Entrando…"; solo una petición | P0 | Sí (Playwright) | Respuesta retenida con `route` |
| LOG-14 | Servidor base | Revisar atributos de los campos | Correo `autocomplete=username`, contraseña `current-password` | P1 | Sí (Playwright) | |
| LOG-15 | Servidor base | Cada error de la lista anterior | Ningún `role=alert` queda vacío | P0 | Sí (Playwright) | Comprobado en cada caso de error |
| LOG-16 | Servidor base | Correo con formato inválido | Mensaje junto al campo, enlazado con `aria-describedby` | P2 | Sí (Playwright) | |
| LOG-17 | `livePg` con usuario real | Credenciales correctas | Redirige a `next` y hay cookie de sesión | P1 | Sí (existente) | `auth-live-session.spec.ts` |

## 4. Instalación (`/setup`)

| ID | Precondición | Pasos | Resultado esperado | Prio | Automatizado | Notas |
|---|---|---|---|---|---|---|
| INS-01 | `setupPg` sin completar | Token incorrecto | Mensaje de error y no avanza | P0 | Sí (existente) | `setup-wizard.spec.ts` |
| INS-02 | `setupPg` | Sexto intento en el mismo minuto | Rechazado por límite de intentos | P0 | Sí (existente) | `setup-wizard.spec.ts` |
| INS-03 | `setupPg` | Paso de propietario | Valida contraseña y crea el propietario | P0 | Sí (existente) | `setup-wizard.spec.ts` |
| INS-04 | `setupPg` | Paso de cierre | Instalación completada; `/setup` responde 404 | P1 | Sí (existente) | `setup-wizard.spec.ts` |
| INS-05 | Producción sin `SETUP_TOKEN` | Abrir `/setup` | No existe (404) | P1 | Sí (existente) | `setup-instance.spec.ts` (unit) |

## 5. Canales y WhatsApp (asistente de 3 pasos)

| ID | Precondición | Pasos | Resultado esperado | Prio | Automatizado | Notas |
|---|---|---|---|---|---|---|
| CAN-01 | Sesión de propietario, lanzador activo (MCG_REPO_DIR) | Pulsar "Conectar WhatsApp" | La app arranca el gateway; no se muestra ningún código ni comando y aparece "Arrancando WhatsApp…". Sin lanzador, el comando va en "Otra forma (avanzado)" | P0 | Parcial (unit de la lógica de arranque: `gateway-arranque.test.ts`) | `secretos-canales-pg.spec.ts` y `setup-wizard.spec.ts` |
| CAN-02 | Comando generado | Esperar 30 minutos (simulado) | Caduca a los 30 min | P0 | Sí (unit) | `PAIRING_TTL_MS` |
| CAN-03 | Código de un solo uso | Canjear dos veces | El segundo canje falla | P0 | Sí (unit) | Cubre `pairing-code.test.ts` (verificar en Fase C) |
| CAN-04 | Gateway no arrancado | Abrir el paso de conexión | Con lanzador: botón "Conectar WhatsApp" (vuelve a arrancar el gateway). Sin lanzador: comando de arranque en "Otra forma (avanzado)" | P1 | No | Requiere gateway real corriendo y sin respuesta |
| CAN-05 | QR caducado | Esperar la caducidad del QR | Muestra acción para generar otro | P1 | No | Requiere el gateway Baileys emitiendo QR real |
| CAN-06 | Cualquier estado | Revisar el badge de estado | Nunca aparece un estado sin texto | P0 | Sí (Playwright) | Pendiente de automatizar en esta ejecución |
| CAN-07 | Vinculación real | Escanear el QR con WhatsApp en un teléfono | El canal queda conectado y la bandeja recibe mensajes | P0 | No | Requiere teléfono real y cuenta de WhatsApp |

## 6. Fuentes

| ID | Precondición | Pasos | Resultado esperado | Prio | Automatizado | Notas |
|---|---|---|---|---|---|---|
| FUE-01 | Servidor base | Abrir `/sources` | Lista real, sin filas de ejemplo | P1 | Sí (Playwright) | |
| FUE-02 | Servidor base | Sincronizar una fila y después todas | Cada acción actualiza su estado | P1 | Sí (Playwright) | Pendiente de automatizar |
| FUE-03 | Servidor base | Fuente en error | Estado "error" con botón de reintento | P1 | Sí (Playwright) | Pendiente de automatizar |
| FUE-04 | Servidor base | Sincronización en curso | Estado "en curso" visible; luego "listo" | P2 | Sí (Playwright) | Pendiente de automatizar |

## 7. Bandeja

| ID | Precondición | Pasos | Resultado esperado | Prio | Automatizado | Notas |
|---|---|---|---|---|---|---|
| BAN-01 | Servidor `envioFallido` | Enviar y reintentar | Envío fallido, reintento y estado final | P0 | Sí (existente) | `bandeja.spec.ts` |
| BAN-02 | Borrador de IA | Aprobar y rechazar | Cada decisión cambia el estado del borrador | P0 | Sí (existente) | `bandeja.spec.ts` |
| BAN-03 | Servidor base | Cambiar de modo (automático, manual) | Cambio aplicado y visible | P1 | Sí (existente) | `bandeja.spec.ts` |
| BAN-04 | Servidor base | Pulsar Cmd+K (Ctrl+K) | Abre la paleta de comandos | P2 | Sí (Playwright) | Pendiente de automatizar |
| BAN-05 | Servidor base | Usar los atajos de teclado | Cada atajo ejecuta su acción | P2 | No | Atajos por revisar uno a uno; alto coste por poco valor |

## 8. Navegación por rol

| ID | Precondición | Pasos | Resultado esperado | Prio | Automatizado | Notas |
|---|---|---|---|---|---|---|
| NAV-01 | Servidor base (propietario) | Revisar la navegación | Grupos "Configurar" y "Admin" visibles | P0 | Sí (Playwright) | |
| NAV-02 | Servidor `operador` | Revisar la navegación | Grupos "Configurar" y "Admin" ausentes (ocultos, no deshabilitados). "Catálogo" visible dentro del grupo "Operar" (WS-F: Catálogo pasó de Configurar a Operar) | P0 | Sí (Playwright) | |
| NAV-03 | Servidor `operador` | Abrir `/admin/health` y `/canales` directamente | No hay acceso (redirección o 403) | P0 | Sí (Playwright) | |
| NAV-04 | Cualquier rol | Revisar landmarks de navegación | Un único `nav` visible | P1 | Sí (Playwright) | |
| NAV-05 | Móvil (375 px) | Abrir el menú | Un único `nav` visible, dentro del menú | P1 | Sí (Playwright) | |

## 9. Accesibilidad

| ID | Precondición | Pasos | Resultado esperado | Prio | Automatizado | Notas |
|---|---|---|---|---|---|---|
| A11Y-01 | Servidor base | Revisar botones solo icono | Todos tienen nombre accesible | P0 | Sí (Playwright) | |
| A11Y-02 | Tokens de diseño | Calcular contraste de success, warning, info y destructive | Al menos 4,5:1 sobre fondo en claro y oscuro | P0 | Sí (unit) | Parsea `globals.css` |
| A11Y-03 | Servidor base | Navegar con Tab | El foco es visible (outline no nulo) | P1 | Sí (Playwright) | |
| A11Y-04 | Servidor base | Revisar landmarks | Un solo `nav` y un `main` | P1 | Sí (Playwright) | |
| A11Y-05 | Servidor base | Revisar encabezados | Exactamente un `h1` y sin saltos de nivel | P2 | Sí (Playwright) | |
| A11Y-06 | `/acceso` | Revisar etiquetas | Cada campo tiene etiqueta asociada | P1 | Sí (Playwright) | |
| A11Y-07 | Lectores de pantalla | Probar con NVDA, VoiceOver u Orca | Los avisos se anuncian al aparecer | P2 | No | Requiere lector de pantalla real |

## 10. Responsive

| ID | Precondición | Pasos | Resultado esperado | Prio | Automatizado | Notas |
|---|---|---|---|---|---|---|
| RES-01 | Servidor base | Abrir `/acceso` a 375, 768 y 1440 px | Sin desbordamiento horizontal | P1 | Sí (Playwright) | |
| RES-02 | Servidor base | Abrir `/inbox` a 375, 768 y 1440 px | Sin desbordamiento horizontal | P1 | Sí (Playwright) | |
| RES-03 | Servidor base | Abrir `/sources` a 375, 768 y 1440 px | Sin desbordamiento horizontal | P1 | Sí (Playwright) | |
| RES-04 | Servidor base | Abrir `/canales` a 375, 768 y 1440 px | Sin desbordamiento horizontal | P1 | Sí (Playwright) | |

## 11. Seguridad

| ID | Precondición | Pasos | Resultado esperado | Prio | Automatizado | Notas |
|---|---|---|---|---|---|---|
| SEG-01 | Gateway con secreto configurado | Revisar `gateway.json` en disco | El secreto no aparece en claro | P0 | No | Requiere ejecutar el gateway y leer el fichero del disco real |
| SEG-02 | Gateway emparejado | Revisar el disco tras el emparejamiento | El token de emparejamiento no se persiste | P0 | No | Mismo motivo que SEG-01 |
| SEG-03 | Servidor live sin sesión | Pedir rutas admin | Redirigen a `/acceso` o responden 401 | P0 | Sí (existente) | `auth-guard.spec.ts` |
| SEG-04 | Servidor base | Pedir una ruta con error y revisar cuerpo y cabeceras | Sin stack ni SQL en la respuesta; sin `X-Powered-By` | P1 | Sí (Playwright) | Detecta cabecera que revela la versión |
| SEG-05 | Servidor base | Revisar cabeceras de `/acceso` | Protección contra framing (`X-Frame-Options` o `frame-ancestors`) | P1 | Sí (Playwright) | Detecta falta de protección ante clickjacking |

## 12. Regresión visual

| ID | Precondición | Pasos | Resultado esperado | Prio | Automatizado | Notas |
|---|---|---|---|---|---|---|
| REG-01 | Servidor base | Abrir `/inbox?ui=error` | Ningún recuadro de error vacío | P1 | Sí (Playwright) | `?ui=` existe solo en la bandeja |
| REG-02 | Servidor base | Abrir `/acceso` y el resto de páginas principales | Sin avisos vacíos | P2 | Sí (Playwright) | |

## 13. Comprensión (novato)

Tareas de comprensión para un participante sin experiencia en la herramienta. Se pasan como tarea moderada o como cuestionario de un minuto: el participante responde sin ayuda y el moderador anota la respuesta. Los criterios de superación están en la columna Notas (procedencia: `docs/ux-review/diagnostico-cognitivo.md`, "Tareas de comprensión"). Las tareas marcadas "Sí" se comprueban también con Playwright; las "No" necesitan a una persona.

| ID | Precondición | Pasos | Resultado esperado | Prio | Automatizado | Notas |
|---|---|---|---|---|---|---|
| COM-01 | Bandeja con una conversación asignada a ti y otra con IA activa | Preguntar qué significan "Asignada a ti" e "IA activa", y qué cambia cada una | Distingue quién lleva la conversación (asignación) de quién responde al cliente (IA). Criterio: 80% sin ayuda | P1 | No (manual) | Depende de CG-13 (WS-B): frase bajo la cabecera. Sin esa frase, el participante no tiene dónde leerlo |
| COM-02 | Servidor base, Canales, asistente de WhatsApp en el paso 1 | Leer el paso 1 "Conectar" y decir qué ventana hay que dejar abierta | El texto indica que el gateway debe seguir abierto en ese equipo mientras WhatsApp depende de él. Criterio: 80% | P1 | Sí (Playwright) · pendiente de spec | Depende de CG-17 (WS-C). Buscar el texto del paso 1 en `whatsapp-wizard.tsx` |
| COM-03 | Servidor `inboxVacia` (sin canales) | Mirar la bandeja vacía y decir qué harías ahora | La bandeja ofrece un siguiente paso ("Conectar WhatsApp") que lleva a `/canales`. Criterio: 90% | P1 | Sí (Playwright) · pendiente de spec | Depende de CG-04 (WS-A). Hoy `bandeja.spec.ts` solo comprueba el texto de vacío |
| COM-04 | Todas las pantallas de usuario, con el texto de la instalación y de los errores visible | Leer el copy de instalación y de errores, y decir qué tiene que configurar el usuario | Ningún texto de usuario nombra variables de entorno (`SETUP_TOKEN`, `DATABASE_URL`, etc.). Criterio: 100% | P1 | Sí (Playwright) · pendiente de spec | Cubre M-01 (`strings.ts`). Lista blanca justificada solo si el término es el nombre del paso técnico |
| COM-05 | Servidor `operador` (sin permiso de Fuentes) | Abrir `/sources` y describir lo que ves | Aviso de permiso con texto, no una redirección sin explicación. Criterio: 90% | P1 | Sí (Playwright) · pendiente de spec | Depende de CG-30 (WS-D). Hoy el operador sale redirigido a `/inbox` sin aviso |
| COM-06 | Servidor base, menú de cuenta abierto | Decir quién está dentro de la app y con qué rol | El menú muestra nombre y rol del usuario activo. Criterio: 90% | P2 | Sí (Playwright) · pendiente de spec | Depende de CG-20 (WS-D). Revisar también que "Cerrar sesión" no sea un control muerto |
| COM-07 | Servidor `envioFallido` o `conflictoAutomode` | Provocar o ver un error de acción (p. ej. reintentar con fallo) y decir qué pasa y qué harías | El aviso tiene texto y una acción que el usuario puede seguir. Criterio: 80% | P1 | Sí (Playwright) parcial | `ux-mutaciones-error.spec.ts` (M-09) comprueba el texto del aviso. La acción siguiente se revisa a mano (M-16) |
| COM-08 | Servidor base con `?ui=cargando`, `?ui=error`, `?ui=desconectado` | Ver cada estado de la bandeja y decir qué significa | Cada estado (cargando, error, sin conexión, bandeja vacía) tiene texto visible. Criterio: 100% | P2 | Sí (existente) | `bandeja.spec.ts` (Estados de la bandeja) |
| COM-09 | Guion de pruebas (`docs/ux-review/guion-pruebas-T1-T7.md`) | Revisar que cada tarea T1 a T7 describe una ruta que existe | Ninguna tarea describe una función inexistente; T6 aparece como no disponible | P2 | Sí (Playwright) | `ux-guion-rutas.spec.ts` (M-15). T3, T5 fallan hasta WS-B, y es lo esperado |

---

## Resultados

Entorno: Linux, Next 16.4.6, Playwright (chromium), `E2E_PORT_OFFSET=100`, `--workers=2`. Para los casos con Postgres se usó una base temporal `agency_examen_*` en el servidor de desarrollo (creada para la ejecución y borrada al terminar); la base de desarrollo no se tocó. El `next dev` del puerto 3000 no se modificó.

### Precondiciones y notas de cierre

- **Specs live (P-08).** Los specs que usan `DATABASE_URL` (`examen-login`, `auth-live-session`, `examen-a11y` y `ux-acceso-cuenta`) necesitan una base con la instalación completada. En una base recién migrada la fila `installation` está en `pending`, `/acceso` redirige a `/registro` (primer uso) y los casos fallan por esa precondición, no por la aplicación (las 22 fallas de la primera pasada). `marcarInstalacionCompletada(url)` (`apps/web/tests/e2e/pg-helpers.ts`) pone `status = 'completed'` en la fila singleton de `installation`; cada spec la llama en `beforeAll`. No se llama desde la configuración global ni desde `setup-wizard.spec.ts`, que depende del primer uso (CRE-03 espera `/registro`). Si la fila no existe, la función lanza error y no la crea.
- **Base temporal.** La base de la ejecución live debe borrarse al terminar (`drop database`). Tras la ejecución, comprobar que no queda ninguna `agency_*` creada para el examen.
- **M-14 y T0 (P-12).** El informe de T0 solo se mide en live. En mock, `alcanzado: false` es el resultado esperado por diseño: el mock no tiene repositorio de canales. No bloquea el cierre.
- **Cerrar sesión sin confirmación (P-14, CG-20).** Decisión tomada: "Cerrar sesión" no pide confirmación, porque se puede volver a entrar con la cuenta.

### Cifras

| Comprobación | Resultado |
|---|---|
| Typecheck (`pnpm --filter web typecheck`) | 0 errores |
| Lint (`pnpm --filter web lint`) | 0 errores |
| Unit (`pnpm --filter web test:unit`) | 9 ficheros, 76 tests, todos pasan |
| E2E `examen-*` (4 specs) | 40 tests: 39 pasan, 1 falla (CRE-01), 0 omitidas |
| E2E completa | 288 tests: 272 pasan, 6 fallan, 10 no se ejecutan (suite serial tras un fallo), 0 omitidas |
| E2E `examen-login` + `setup-page` + `setup-wizard` (con `DATABASE_URL`, `--workers=1`, `E2E_PORT_OFFSET=100`) | 27 tests. Dos ejecuciones seguidas tras las correcciones: 27 pasan, 0 fallan, 0 omitidas (run 1, antes de corregir la aserción del operador: 26 pasan, 1 falla) |

**Casos del plan:** 77. Automatizados (Sí): 68 (41 Playwright, 11 existentes, 16 unit). Manuales (No): 9. Cinco marcados como "Sí (Playwright)" pero "pendiente de automatizar" en el plan no tienen spec todavía: FUE-02, FUE-03, FUE-04, BAN-04 y CAN-06. Los specs `examen-*` cubren 33 IDs del plan.

### Bugs corregidos

| Severidad | Bug | Archivo | Casos |
|---|---|---|---|
| P0 | `Alert` descartaba sus hijos: los avisos de error del login y el de sesión caducada salían vacíos | `apps/web/src/components/ui/alert.tsx` | LOG-01 a LOG-08, LOG-10, REG-01 |
| P1 | Se exponía `X-Powered-By: Next.js` y no había protección contra framing (clickjacking) | `apps/web/next.config.mjs` | SEG-04, SEG-05 |
| P1 | La cabecera de la bandeja desbordaba horizontalmente a 375 px | `apps/web/src/components/inbox/three-column-inbox.tsx` | RES-02 |
| P1 | Un operador recibía 200 en `/canales` y `/sources` (con aviso, sin datos de admin) en vez de redirección | `apps/web/src/app/canales/page.tsx`, `apps/web/src/app/sources/page.tsx`, nuevos `layout.tsx` de ambas secciones | NAV-03 |
| P1 | Ajustes de IA no guardaba: el `<select>` nativo de Radix salía sin opciones y la acción respondía "Revisa los datos marcados". Causa: el wrapper `SelectItem` no envolvía el texto en `SelectPrimitive.ItemText`, que es el que registra las `<option>` y el texto de `SelectValue` | `apps/web/src/components/ui/select.tsx` (ItemText); `apps/web/src/app/ajustes/ia/forms.tsx` (provider y profile como inputs ocultos sincronizados con el estado); `apps/web/src/app/settings/page.tsx` (zona horaria e idioma con `name` e `id` de etiqueta) | Ajustes de IA (`setup-wizard`, "ajustes de IA") |
| P1 | El formulario de acceso no tenía `method="post"`: si se enviaba antes de hidratar, la contraseña iba en la URL | `apps/web/src/app/acceso/login-form.tsx` | LOG-11 a LOG-13 (riesgo) |
| P2 | `/canales` en estado de aviso no tenía `h1` | `apps/web/src/app/canales/page.tsx` | A11Y-05 |

### Bugs abiertos

| Severidad | Bug | Motivo |
|---|---|---|
| P3 | CRE-01: `admin@local` devuelve 400 (Better Auth rechaza el correo mal formado) y el plan pide 401 | No da acceso ni cookie. Decidir si el plan acepta 400 o el servidor debe responder 401. La aserción se mantiene en rojo |
| P2 | `setup-page` (2): el `/setup` de los servidores mock y live muestra el formulario de token en vez de la lista de pasos | Preexistente (idéntico en HEAD). Causa: `apps/web/.env.local` define `SETUP_TOKEN` y Next lo carga también en los servidores E2E, que no lo sobrescriben. Pendiente: poner `SETUP_TOKEN: ""` en `DATA_MODE_ENV` de `playwright.config.ts` |
| P2 | `setup-wizard` paso 3 (y 9 tests sin ejecutar tras él, por ser serial): el test busca el label "Contraseña (mínimo 12 caracteres)" | Cambio sin commit del usuario en `apps/web/src/app/setup/wizard-forms.tsx`: el label es "Contraseña" con pista "Mínimo 12 caracteres.". Pendiente decidir si el test o la UI mandan (no se tocó) |
| P3 | Sin JavaScript (o antes de hidratar) el formulario de acceso no tiene manejador: el envío queda sin efecto | Requiere decidir si el login debe funcionar sin JS |

### Diagnóstico de los fallos de la suite (3 specs: `auth-inbox-guard`, `setup-page`, `setup-wizard`)

Log: `/tmp/qa-fallos-1.log` (antes de corregir), `/tmp/qa-head-fallos.log` (HEAD), `/tmp/qa-fallos-3.log` (después).

| Fallo | Causa | Origen | Acción |
|---|---|---|---|
| `auth-inbox-guard` live: `/acceso` (y el redirect de `/inbox`) responde 500 | `/acceso` llamaba a `getRuntime()` sin protección; con la clave maestra inválida del servidor `live` lanza `ENCRYPTION_MASTER_KEY no es base64` | Nuestro (en HEAD pasa) | Corregido en `apps/web/src/app/acceso/page.tsx`: la comprobación de instalación pendiente va en `isInstallationPending()` con `try/catch`; sin aviso si falla |
| `setup-page` mock y live (2) | `SETUP_TOKEN` de `.env.local` se hereda en los servidores E2E y `/setup` pide token | Preexistente (HEAD igual) | Sin tocar; ver tabla de bugs abiertos |
| `setup-wizard` (en HEAD fallaba antes: auto-setup de HEAD completaba la instalación y `not-found` lanzaba `strings.notFound.title`) | En el árbol de trabajo, `/acceso` migraba la base al sondearla el `webServer` de `setupPg`; el test la recrea vacía y el runtime cacheado no vuelve a migrar | Nuestro | Corregido el sondeo en `apps/web/playwright.config.ts`: `setupPg` usa `/setup` (responde el token antes de tocar la base). El test ahora pasa el token y el "sexto intento" |
| `setup-wizard` paso 3 | Label de contraseña cambiado en `wizard-forms.tsx` (cambio del usuario) | Cambio sin commit del usuario | Pendiente |

Cifras de los 3 specs: antes, 6 pasan, 4 fallan, 12 omitidos (el wizard no corrió por falta de `DATABASE_URL` en el entorno del runner). Con `DATABASE_URL` y tras la corrección: 10 pasan, 3 fallan (`setup-page` x2, `setup-wizard` paso 3), 9 sin ejecutar. En HEAD (mismo toolchain, código de HEAD): 9 pasan, 3 fallan (`setup-page` x2 y el wizard en "cuatro tokens"), 10 sin ejecutar. El fallo del sexto caso de la suite completa (6 frente a 5 aquí) no está en estos 3 specs; según el resto del informe corresponde a CRE-01 (`examen-login`), sin verificar en esta ejecución.

Los 9 tests del wizard sin ejecutar no se pueden correr hasta que el paso 3 pase, porque el wizard es serial y depende del estado de los anteriores.

### Cambios en tests y plan (sin relajar aserciones)

- Los casos de interfaz de `/acceso` (LOG, RES-01, A11Y-03, A11Y-06, SEG-04, SEG-05) usan el servidor `livePg`, no el base. En mock hay sesión fija y `/acceso` redirige a `/inbox`; el plan decía "servidor base". Estos casos requieren `DATABASE_URL`.
- NAV-02: el grupo "Configurar" sigue visible para el operador con "Catálogo" (permiso `inbox:read`). El plan decía que el grupo no aparece; el test comprueba que sólo queda ese enlace y que Canales, Fuentes, Ajustes y el grupo Admin están ocultos. Conviene confirmar la intención. **Resuelto (WS-F):** "Catálogo" va en el grupo Operar (CG-36), así que el operador no ve el grupo Configurar y el test comprueba que ese grupo no existe para él. El resultado anterior se conserva como registro.
- Selector de alertas excluye el anunciador de rutas de Next (`role="alert"`, vacío y oculto).
- `openAcceso` espera a la hidratación antes de rellenar el formulario (antes había carreras en la primera compilación).
- Helper de nombre accesible (A11Y-06) sigue `input.labels`.
- `setup-wizard`, "un operador ve la bandeja": la aserción esperaba un aviso `role="alert"` en `/canales`. Desde NAV-03 la app redirige al operador a `/inbox` (layout de `/canales`). Se cambió la aserción a la redirección y a que no aparezca el título de Canales: es más estricta que la anterior, no más laxa.
- Flujo Cloud API (rotación de credenciales y comprobación de salud) pendiente de UI; sin pruebas hasta que se reintroduzca. Se eliminaron los dos tests correspondientes de `setup-wizard.spec.ts`.

### Pendiente manual (procedimiento para el usuario)

- **LAU-12** (doble clic): en el escritorio con entorno gráfico, instalar el acceso directo con `scripts/launcher/install-desktop.sh`, hacer doble clic en "MultiChat Gateway" y comprobar que abre el navegador en `/acceso`.
- **LAU-13** (Ctrl+C): arrancar el lanzador desde una terminal, pulsar Ctrl+C y comprobar con `ps` que no quedan procesos de la app.
- **CAN-04, CAN-05, CAN-07** (WhatsApp real): con el gateway Baileys arrancado, abrir `/canales`, escanear el QR con un teléfono y comprobar que el canal queda conectado y que un mensaje entrante llega a la bandeja. Esperar la caducidad del QR para ver la acción de regenerarlo.
- **SEG-01, SEG-02**: tras emparejar el gateway, revisar `gateway.json` en disco: el secreto y el token de emparejamiento no deben aparecer en claro.
- **A11Y-07**: con NVDA, VoiceOver u Orca, provocar un error de login y comprobar que el aviso se anuncia.
- **BAN-05**: probar los atajos de teclado de la bandeja uno a uno.
- **CRE-01**: decidir la regla 400 frente a 401 (ver bugs abiertos).
