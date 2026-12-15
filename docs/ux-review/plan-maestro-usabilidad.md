# Plan maestro de usabilidad, interfaz y calidad

**Entrada:** `docs/ux-review/diagnostico-cognitivo.md` (39 hallazgos CG-01 a CG-39, con líneas de código y métricas base M-01 a M-16) y la auditoría previa de la conversación del 2026-12-05.
**Rama:** `ux/sincronizacion-lanzador-qa`.
**Línea base (antes de este plan):** typecheck 0 errores; lint limpio; unit 85/85 (10 ficheros).
**Aprobación:** plan pre-aprobado por el propietario del proyecto para ejecución.

---

## 1. Objetivo y criterio de 10/10

Un **novato** debe poder, sin ayuda externa y sin terminal adicional, conectar WhatsApp, sincronizar y atender un lead con precio (T0 a T4), y ninguna pantalla debe mentir sobre su estado ni dejar un control sin efecto.

**10/10 significa** que se cumplen todos estos criterios a la vez:

1. Todos los hallazgos del diagnóstico marcados como *en alcance* tienen su criterio de aceptación cumplido y verificado (sección 4).
2. Las métricas M-01 a M-16 están en su objetivo, o su excepción está justificada en la sección 6.
3. Verificación en verde: `pnpm typecheck`, `pnpm lint`, `pnpm test:unit` en `apps/web`; `pnpm --filter gateway-baileys` tests si se tocó el gateway.
4. Suite E2E en modo mock sin fallos nuevos frente a la línea base, más los specs nuevos de este plan.
5. Ninguna cadena de UI nueva fuera de `strings.ts` (decisión D3 del plan UX) y tuteo en todo el copy nuevo (D2).
6. Cero colores de paleta directa (D4).

Un ítem que requiere una **decisión de producto** no se implementa por iniciativa propia: se deja como excepción documentada (sección 6), y su criterio sigue abierto hasta que se decida.

---

## 2. Decisiones de este plan

| ID | Decisión | Motivo |
|---|---|---|
| P1 | **CG-02 (alta de operadores y recuperación de contraseña) no se implementa en esta ronda.** Es una decisión de producto (cómo se invita: correo, enlace, aprobación del propietario). Queda como excepción. | El propio diagnóstico lo marca como decisión previa. Inventar un flujo de invitación sería construir sobre una suposición. |
| P2 | **No se construyen cotizaciones (T6) ni motivo de escalado con UI nueva.** Se ajusta el guion (CG-12) y el motivo de la IA (CG-11) sí se muestra, porque ya tiene datos y claves. | T6 es una funcionalidad entera, fuera de un paquete de UX. |
| P3 | **Cloud API (CG-29):** la tarjeta deja de decir "Conectado" y se marca "Próximamente". No se implementa el formulario. | Es un estado falso; corregirlo no exige construir el canal. |
| P4 | **Los agentes no ejecutan Playwright en paralelo.** Playwright usa puertos fijos (3000 a 3011, offset con `E2E_PORT_OFFSET`). Solo el integrador corre la suite E2E al final. | Evita choques de puertos y de base de datos entre agentes. |
| P5 | **Sin commits.** Los cambios quedan en el árbol de trabajo para revisión. | Es una acción que el propietario no ha pedido todavía. |
| P6 | **Edición de `strings.ts` con `Edit`, nunca con `Write`.** Varios paquetes añaden claves a la vez. | Evita sobrescribir el trabajo de otro paquete. |

---

## 3. Paquetes de trabajo y propiedad de archivos

Cada paquete tiene un agente. Un archivo tiene **un solo dueño de lógica**. Donde dos paquetes tocan el mismo archivo, se indica la región que edita cada uno.

| Paquete | Hallazgos | Archivos propios | Dependencias |
|---|---|---|---|
| **WS-A · Estados honestos y errores de la bandeja** | CG-01, CG-03, CG-04, CG-05, CG-09, CG-26, CG-35, M-09, M-10, M-11, M-13 | `components/inbox/three-column-inbox.tsx`, `components/inbox/conversation-list.tsx`, `components/inbox/conversation-view.tsx` (zona de acciones de mensaje y reintento), `app/inbox/inbox-mock-page.tsx` | Ninguna |
| **WS-B · Modo IA, borrador y panel de contexto** | CG-10, CG-11, CG-13, CG-14, CG-15, CG-22, CG-23, CG-24, CG-27 | `components/inbox/conversation-view.tsx` (cabecera de modo, zona de borrador, campo de texto), `components/inbox/context-panel.tsx`, `components/inbox/conversation-view.tsx` solo en esas zonas | WS-A termina antes de tocar `conversation-view.tsx`; ver orden de integración |
| **WS-C · Lanzador, WhatsApp y fuentes** | CG-16, CG-17, CG-18, CG-28, CG-39 | `scripts/launcher/multichatgateway.sh`, `scripts/launcher/*.desktop`, `app/canales/whatsapp-wizard.tsx`, `app/canales/pairing-code.ts`, `app/canales/page.tsx` (solo tarjeta Cloud API, CG-29), `app/sources/page.tsx`, `app/sources/sync-controls.tsx` | Ninguna |
| **WS-D · Acceso, cuenta y navegación** | CG-19, CG-20, CG-30, CG-34, CG-36, CG-31 (en acceso y registro) | `app/acceso/login-form.tsx`, `app/acceso/page.tsx`, `app/acceso/auth-errors.ts`, `app/registro/registro-form.tsx`, `app/layout-shell.tsx`, `app/settings/page.tsx`, `app/canales/page.tsx` (solo la redirección de permiso, si aplica) | Ninguna |
| **WS-E · Listas, datos y estados vacíos** | CG-04 (bandeja vacía, con WS-A), CG-06, CG-07, CG-08, CG-25, CG-37 | `app/contacts/page.tsx`, `app/catalog/page.tsx`, `app/projects/page.tsx`, y copy de ventana cerrada en `strings.ts` (bloque `inbox`) | Ninguna |
| **WS-F · Glosario, copy y tono** | CG-08 (copy), CG-21, CG-31, CG-32, CG-33, CG-38, M-01, M-02, M-08, M-16 | `lib/strings.ts` (dueño del archivo entero para reestructurar términos), `app/ajustes/ia/profiles.ts`, `app/setup/*` (solo copy) | Ninguna. Debe terminar antes que los demás consoliden, o cada agente usa claves ya existentes. |
| **WS-G · Guion, comprensión y calidad QA** | CG-12, M-14, M-15, y specs nuevos para M-09 a M-13 y tareas de comprensión | `docs/ux-review/guion-pruebas-T1-T7.md`, `docs/qa/examen-qa.md`, `apps/web/tests/e2e/ux-*.spec.ts` (nuevos) | Escribe specs con los criterios; no los ejecuta contra la UI hasta la fase de integración |

### Orden de ejecución

1. **Fase 1 (paralelo):** WS-A, WS-C, WS-D, WS-E, WS-F, WS-G. WS-B espera a que WS-A libere `conversation-view.tsx`.
2. **Fase 2:** WS-B sobre `conversation-view.tsx`, una vez WS-A ha terminado.
3. **Fase 3 (integración, yo):** typecheck, lint y unit sobre el árbol completo; suite E2E mock completa; revisión de métricas M-01 a M-16; corrección de lo que falle; repetir hasta 10/10.

---

## 4. Criterios de aceptación por hallazgo

Los criterios son los del diagnóstico. Estos son los que se verifican de forma objetiva:

| Hallazgo | Criterio verificable |
|---|---|
| CG-01 | "Comprobar estado" no aparece en un mensaje que el servidor no puede consultar, o el texto y la acción coinciden con lo que hace. Test M-10. |
| CG-03 | La cabecera de la bandeja no muestra "Conectado" sin una comprobación real. Sin datos, muestra "Comprobando…" o "Sin conexión". |
| CG-04 | Bandeja vacía sin canal conectado: muestra un `EmptyState` con `action` que enlaza a `/canales`. |
| CG-05 | A 375 px, la lista de conversaciones es visible y una conversación se abre en 2 toques. Test M-11. |
| CG-06 | Contactos, catálogo y proyectos muestran datos reales o un estado vacío honesto. No hay buscador sin función. |
| CG-08 | El texto de ventana cerrada no promete plantillas que no existen. |
| CG-09 | Toda acción fallida (asignar, modo, decidir borrador, reintentar) muestra un `role="alert"` con texto. Test M-09. |
| CG-10 | El borrador se puede editar y aprobar tras editar. T3 completable. |
| CG-11 | El motivo de la intervención de la IA se muestra junto al estado de la conversación cuando existe. |
| CG-13 | Una frase bajo la cabecera explica qué significa "IA activa" y "Asignada a ti". |
| CG-14 | Al cambiar de modo aparece confirmación visible con opción de deshacer durante 5 s. |
| CG-15 | Con la IA activa, el campo de respuesta avisa de que la IA también puede responder. |
| CG-16 | El comando de reanudación solo aparece cuando puede funcionar en ese equipo; si no, se explica qué hacer. |
| CG-17 | El paso 1 de WhatsApp dice qué ventana dejar abierta. El lanzador imprime la URL y explica que WhatsApp depende de esa ventana. |
| CG-18 | Los seis mensajes de error del lanzador dicen qué pasó y qué hacer, sin jerga (`setsid`, `pnpm dev`). |
| CG-19 | El enlace "Crea una cuenta" no aparece cuando ya hay una organización. Test M-12. |
| CG-20 | El menú de cuenta muestra nombre y rol, y "Cerrar sesión" está activo (o el menú no lo ofrece sin función). M-05 a 0. |
| CG-21 | Un término por concepto en toda la UI. M-08 cumplido con el glosario de 8 términos definido en WS-F. |
| CG-22 | Ningún control cuyo único efecto sea un aviso. M-04 a 0. |
| CG-23 | El borrador pendiente usa `warning` o `info`, no `destructive`. |
| CG-24 | El panel de contexto permite cambiar la etapa con un botón que llama a la misma acción que Cmd+K. |
| CG-25 | Chips de segmento con contador en la lista de conversaciones. |
| CG-26 | El control de asignar es visible, tiene texto accesible y es alcanzable con Tab. Test M-13. |
| CG-27 | Estados y tiempos de la bandeja en `text-xs` o mayor. M-03 a 0 en estados y tiempos. |
| CG-28 | La fila de Fuentes usa la misma etiqueta de estado que el criterio de T0 ("Activo"). |
| CG-29 | Con canal Cloud API, la tarjeta dice "Próximamente", no "Conectado" (P3). |
| CG-30 | Un operador que abre `/sources`, `/canales` o `/settings` ve un aviso de permiso y no una redirección muda. |
| CG-31 | Ningún error menciona soporte inexistente ni "el canal" sin decir cuál. M-16. |
| CG-32 | M-01 y M-02 a 0 fuera de la lista blanca. |
| CG-33 | La pantalla de instalación no nombra Vercel, Neon, Inngest ni Ably en el copy de usuario. |
| CG-34 | Los errores de registro se asocian a su campo. |
| CG-36 | El operador no ve un grupo con un único ítem. Cumple NAV-02. |
| CG-37 | Un solo título por página (sin `CardTitle` repetido). |
| CG-38 | Cada atajo de la paleta en una línea con su acción. |
| CG-39 | "Sincronizar todo" deshabilitado muestra el motivo ("Conecta un canal para sincronizar."). |
| CG-12 | El guion T5, T6 y T7 dice qué está disponible. T6 marcado "no disponible en esta versión". M-15 para las tareas que sí existen. |
| M-14 | Existe un informe de clics y tiempo hasta el primer mensaje (T0 y T1) generado por Playwright. |

**Excepciones aceptadas (no bloquean el 10/10 si están documentadas):**

- CG-02 (alta de operadores y recuperación de contraseña): **decisión de producto pendiente**, ver P1.
- T6 (cotización) y el motivo completo de escalado en guion: ver P2.

---

## 5. Métricas de cierre

Se recalculan al final con los mismos comandos del diagnóstico. Resultado esperado: **M-01 a M-05, M-06, M-08, M-16 en objetivo; M-09 a M-15 con test en verde.**

---

## 6. Excepciones y riesgos

| Ítem | Estado | Quién decide |
|---|---|---|
| CG-02 alta de operadores | **Abierto.** Requiere diseño de invitación. | Propietario del producto |
| T6 cotización | **No disponible.** Guion corregido (CG-12). | Propietario del producto |
| Tests nuevos que dependen de DB real | Se marcan `skip` si no hay `DATABASE_URL`, como hoy. | Equipo |

---

## 7. Registro de ejecución

Estado a 2026-12-05. "Hecho" significa implementado en el árbol de trabajo, sin commits. Ninguna fila marca como verificada una comprobación que no se haya ejecutado: la suite E2E (mock y live) la ejecuta el integrador con `E2E_PORT_OFFSET=100`.

Fases 1 a 5: hechas según el propietario. Las filas de la tabla cubren las fases 1 a 3 del plan original; los informes de cada fase están en la sección de cada paquete.

| Fase | Paquete | Estado | Verificación |
|---|---|---|---|
| 1 | WS-A a WS-G (diagnóstico de fase 1) | Hecho | Unit y E2E mock: pendientes del integrador. Sin verificación live |
| 1 | W1 lanzador y vinculación (D-17, P-01, P-02) | Hecho | Pendiente: LAU-12 y LAU-13 (manuales) |
| 1 | W3 mensajería, envío manual con IA activa (D-15, P-07) | Hecho | Pendiente de E2E |
| 1 | W4 bandeja y estado real (P-03, P-04) | Hecho | Pendiente de E2E mock |
| 2 | WS-B (envío manual con IA activa) | Hecho | Pendiente de E2E |
| 2 | W2 usuarios y contraseñas (D-02, P-06): alta sin correo, contraseña temporal, cambio obligatorio y restablecimiento desde Ajustes | Hecho | Pendiente de verificación live |
| 3 | W5 cierre (P-08 a P-14) | Hecho en la parte documental y de herramientas: P-08 (helper en cuatro specs live, nota en el examen), P-11 (`check:strings`), P-12 y P-14 documentados en `docs/qa/examen-qa.md`, P-13 (esta sección) | Suite live completa (P-10) y borrado de la base temporal (P-09): pendientes del integrador |

**Abierto:**

- **P-05 (CG-07), precio desde la conversación.** El precio del catálogo no aparece en la conversación porque el modelo no vincula la conversación con el producto citado. Queda abierto; no se ha implementado el enlace al catálogo desde el panel de contexto como sustituto.
- **Verificación live.** Suite live completa (P-10), medición live de T0 (P-12) y borrado de `agency_ux_e2e` (P-09) los ejecuta el integrador. Ningún hallazgo queda verificado live hasta entonces.
- **M-07 (P-11).** 61 claves de `strings.ts` sin referencias en `apps/web/src` y `tests/e2e` (de 633). No se han borrado porque superan el umbral de 15 del plan. Criterio para decidir cada una: comprobar si es uso dinámico o planificado, y si no, eliminarla.
