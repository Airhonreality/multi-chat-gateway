# Guion de pruebas moderadas — T1 a T7

**Producto:** Agency Core — Bandeja de mensajería multicanal (modo mock)
**Objetivo:** Validar que la interfaz se entiende y se puede usar sin ayuda antes de congelar los contratos de UI.
**Método:** Pruebas moderadas con tareas guiadas, grabación de pantalla y observación directa.
**Participantes:** Operadores reales de la agencia (número a definir por el equipo de usabilidad).
**Duración estimada:** 45-60 minutos por participante.
**Moderador:** Guía al participante, no interviene salvo para aclarar la tarea, registra observaciones.

---

## Tareas y escenarios

| Tarea | Escenario | Criterio de éxito |
|-------|-----------|-------------------|
| **T0** | Conectar WhatsApp y sincronizar desde cero | Participante completa el asistente de WhatsApp (Conectar, Escanear QR, Listo) sin ayuda, sin editar variables de entorno ni copiar secretos, y comprueba que la fuente queda sincronizada. |
| **T1** | Atender un chat nuevo de un lead y responder una pregunta de precio | Participante encuentra la conversación nueva, lee la pregunta de precio y envía una respuesta con el precio correcto, sin ayuda. |
| **T2** | Tomar un chat de la IA y escribir manualmente | Participante identifica que una conversación está en modo IA, cambia a modo humano y escribe una respuesta manual. |
| **T3** | Aprobar o editar un borrador de la IA que requiere aprobación | Participante identifica un borrador pendiente, lo revisa y lo aprueba o lo edita antes de enviar. |
| **T4** | Recuperarse de un envío fallido | Participante identifica un mensaje con estado "fallido", reintenta el envío y verifica que cambie a "enviado". |
| **T5** | Encontrar un cliente con Cmd+K y mover su etapa en el pipeline | Participante usa Cmd+K para buscar un cliente, abre su conversación y cambia su etapa en el panel de contexto. |
| **T6** | Crear una cotización desde una conversación *(no disponible en esta versión)* | Participante crea una cotización desde la conversación activa, agrega ítems y la envía. |
| **T7** | Entender por qué la IA escaló una conversación *(parcial: solo indicador)* | Participante identifica una conversación escalada y encuentra el motivo del escalado en el panel de contexto o indicador de IA. |

### Disponibilidad de cada tarea en esta versión

Cada tarea indica qué ruta existe hoy en la interfaz. Los criterios de éxito de la tabla anterior no cambian; solo cambia lo que el participante puede encontrar.

| Tarea | Ruta que existe en esta versión | Estado |
|-------|---------------------------------|--------|
| T0 | Canales › alta de WhatsApp (Conectar, Escanear QR, Listo) › Fuentes › Sincronizar | Disponible |
| T1 | Bandeja › conversación del lead › campo de respuesta › Enviar | Disponible |
| T2 | Bandeja › cabecera de la conversación › Activar IA / Pasar a humano | Disponible |
| T3 | Bandeja › conversación con borrador pendiente › Aprobar / Rechazar | Parcial: **editar el borrador no existe** hoy. Lo implementa WS-B (CG-10). Hasta entonces el participante solo puede aprobar o rechazar. |
| T4 | Bandeja › mensaje con estado Fallido › Reintentar | Disponible |
| T5 | Cmd+K (Ctrl+K) › buscar el cliente › abrir su conversación | Parcial: **cambiar la etapa solo existe desde Cmd+K**. El panel de contexto muestra la etapa, pero sin botón. Lo implementa WS-B (CG-24). |
| T6 | — | **No disponible en esta versión.** No hay ruta para crear cotizaciones desde la conversación. Excluida de la métrica de éxito hasta que exista (plan maestro, P2). |
| T7 | Bandeja › conversación en modo IA o humano › indicador de modo | **Parcial: solo indicador.** El indicador muestra el modo, pero el motivo completo del escalado no se muestra. El motivo llega con CG-11 (WS-B); si no se completa, queda como excepción. |

### T3 — Aprobar o editar un borrador (disponibilidad parcial)

**Ruta hoy:** Bandeja › conversación con "Borrador pendiente de aprobación" › **Aprobar**. La edición del borrador es la parte que WS-B implementa (CG-10). Si el participante busca editar y no puede, se anota como error de la tarea, no como fallo del guion.

### T5 — Encontrar un cliente y cambiar su etapa (disponibilidad parcial)

**Ruta hoy:** Cmd+K › escribir el nombre › abrir la conversación › cambiar la etapa desde la paleta. El panel de contexto debe ganar un botón para cambiar la etapa (CG-24, WS-B); hasta entonces el participante no lo encontrará allí.

### T6 — Crear una cotización (no disponible)

**Estado:** no disponible en esta versión. No se programa ni se observa. Se mantiene en la tabla para que el registro de observaciones tenga la fila, pero no cuenta para la aprobación de T1 a T7 hasta que exista la funcionalidad.

### T7 — Motivo del escalado (parcial: solo indicador)

**Ruta hoy:** indicador de modo en la cabecera de la conversación. El motivo completo de la intervención de la IA queda fuera de esta versión (excepción P2 del plan maestro); si WS-B lo muestra (CG-11), la tarea pasa a completa.

### T0 — Conectar WhatsApp y sincronizar desde cero

**Escenario:** el equipo de prueba no tiene WhatsApp conectado. El participante da de alta el canal desde **Canales**, sigue los tres pasos del asistente y después sincroniza la fuente desde **Fuentes**. Se le entrega solo el equipo y el teléfono con WhatsApp; no se le da documentación.

**Criterio de éxito:**
- Completa los pasos Conectar, Escanear QR y Listo sin ayuda.
- No edita variables de entorno, no copia secretos a mano y no lee documentación externa.
- Al terminar, el estado del gateway es "Conectado" y, tras pulsar **Sincronizar**, la fuente muestra "Listo" y el canal "Activo".
- Tiempo de referencia: menos de 5 minutos, sin contar el tiempo de escaneo del QR.

**Pasos:**
1. Abrir **Canales** sin ayuda y localizar el alta de WhatsApp.
2. Paso 1 "Conectar WhatsApp": pulsar el botón **Conectar WhatsApp**. La app arranca WhatsApp sola; el botón muestra "Arrancando WhatsApp…" mientras tanto. No hay que escribir ni pegar nada.
3. Esperar a que aparezca el código QR en el propio asistente (en el mismo ordenador donde debe quedar conectado WhatsApp).
4. Paso 2 "Escanear QR": escanear el código desde el teléfono (WhatsApp › Dispositivos vinculados › Vincular un dispositivo). Si el código no aparece o caduca, usar "Volver a arrancar WhatsApp" o "Actualizar QR".
5. Paso 3 "Listo": comprobar el estado, el último latido y la última sincronización.
6. Ir a **Fuentes** y pulsar **Sincronizar** en la fila (o **Sincronizar todo**). La fila debe pasar por "Sincronizando…" y terminar en "Listo".

**Variante opcional (con moderador):** dejar caducar el comando (30 min) o no ejecutarlo. El asistente debe ofrecer la acción correspondiente ("Generar comando nuevo" o "Actualizar QR") sin que el participante tenga que buscar ayuda fuera de la pantalla.

---

## Protocolo de la sesión

1. **Bienvenida y consentimiento (5 min):** Explicar el propósito, grabar pantalla, firmar consentimiento.
2. **Tareas guiadas (30-40 min):** El moderador lee cada tarea en orden. El participante intenta completarla sin ayuda.
3. **Preguntas posteriores (5-10 min):** Preguntas abiertas sobre claridad, confusión y sugerencias.
4. **SUS (5 min):** El participante completa la escala de usabilidad del sistema.

---

## Reglas para el moderador

- No ayudar al participante a completar una tarea, salvo que se bloquee completamente.
- Registrar cada acción, clic y navegación.
- Registrar errores, dudas y comentarios verbales.
- No corregir al participante en tiempo real.
- Mantener neutralidad en las respuestas.

---

## Registro de observaciones (por tarea)

| Tarea | Éxito (S/N) | Ayuda requerida (S/N) | Errores observados | Tiempo (seg) | Comentarios |
|-------|-------------|----------------------|-------------------|--------------|-------------|
| T0 | | | | | |
| T1 | | | | | |
| T2 | | | | | |
| T3 | | | | | |
| T4 | | | | | |
| T5 | | | | | |
| T6 | | | | | |
| T7 | | | | | |

---

## Criterios de aprobación (definidos en docs/07-plan-maestro.md, E4)

- Éxito en tareas críticas (T0 a T4): objetivo de 90% o más, sin ayuda. T0 se añade como crítica porque es el alta de la fuente de mensajes.
- Errores por tarea: registrados y clasificados por severidad.
- Tiempo por tarea: referencia contra la versión anterior, si existe.
- SUS: objetivo de 75 o más.

**Puerta:** El equipo de usabilidad firma la aprobación de los flujos T1 a T7. Hasta esa firma, los contratos de UI pueden cambiar.
