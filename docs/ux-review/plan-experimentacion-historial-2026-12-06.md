# Plan de experimentación: carga de historial de WhatsApp (2026-12-06)

## Objetivo

Encontrar la forma de cargar el historial de un chat de WhatsApp con un cliente no oficial que sea:

1. **Fiable**: cada petición devuelve respuesta o se marca como fallida con causa conocida.
2. **Ordenada**: primero los chats recientes, después hacia atrás, y bajo demanda para el resto.
3. **Respetuosa**: ritmo bajo, sin ráfagas, sin patrones que parezcan automatización agresiva.
4. **Medible**: progreso real por chat, no solo por mensaje.

Si el resultado sirve, se empaqueta como fork de Baileys y se propone a la comunidad. **Publicar requiere confirmación explícita del usuario.**

## Reglas de seguridad para experimentos en vivo

- Solo se experimenta sobre la cuenta de pruebas del usuario, con su aprobación previa de la sesión abierta.
- Máximo 3 peticiones por experimento hasta tener un resultado; después se espera.
- Parar de inmediato ante 401, 403, 429, `device_removed` o `conflict`.
- Nunca borrar `apps/gateway-baileys/data` ni la sesión sin copia de seguridad.
- Cada experimento se hace sobre una **copia** del gateway en un directorio temporal, nunca sobre el gateway en marcha del usuario, para no competir por la sesión.

## Hipótesis a verificar (en orden)

| ID | Hipótesis | Cómo se comprueba | Resultado esperado si es cierta |
|----|-----------|-------------------|--------------------------------|
| H1 | Las unidades del timestamp de `oldestMsgTimestampMs` son incorrectas (WhatsApp espera segundos). | Mismo chat, dos peticiones: una en ms, otra en s. Comparar si llega `messaging-history.set` con `syncType=6`. | Solo una de las dos devuelve mensajes. |
| H2 | La petición no llega a WhatsApp (falta un atributo o un estado de sesión). | Mirar en el log del socket la respuesta `peerDataOperation` (ack del servidor). | Ack de error o ausencia de ack. |
| H3 | La respuesta llega, pero con un `peerDataRequestSessionId` distinto. | Registrar todos los ids de respuesta y compararlos con los enviados. | Ids que no coinciden. |
| H4 | El problema depende del tipo de chat (`@lid` frente a `@s.whatsapp.net`). | Muestra de 5 chats de cada tipo; contar respuestas. | Diferencia clara entre tipos. |
| H5 | El problema depende de la antigüedad (chats con mensajes muy antiguos no tienen respuesta). | Peticiones a chats recientes y antiguos. | Respuesta solo en los recientes. |
| H6 | El ritmo de peticiones provoca que WhatsApp deje de responder. | Dos peticiones seguidas frente a peticiones separadas 30 s. | Solo la segunda responde. |
| H7 | La carga inicial (`syncFullHistory: true`) ya trae los chats recientes y no hace falta pedir por chat. | Medir cuántos chats y mensajes llegan en la sincronización inicial, sin ON_DEMAND. | Cobertura alta de chats recientes sin peticiones extra. |

## Fases

### Fase 0: preparación (sin tocar WhatsApp)
- Copia de seguridad de `apps/gateway-baileys/data`.
- Entorno de experimentos: directorio `apps/gateway-baileys/experiments/` (solo local, no se incluye en el build).
- Harness: un script que lance un socket con la misma sesión **solo si** el gateway del usuario está parado; si no, se usa la sesión en modo lectura de logs.
- Registro de cada experimento en `docs/ux-review/experimentos/` con fecha, hipótesis, parámetros y resultado.

### Fase 1: diagnóstico (H1–H3)
- Un experimento por hipótesis.
- Criterio de salida: causa identificada o descartada con evidencia.

### Fase 2: alcance (H4–H5)
- Muestra estratificada: 5 chats recientes y 5 antiguos, por tipo.
- Criterio de salida: tabla de tasa de respuesta por tipo y antigüedad.

### Fase 3: ritmo (H6)
- Dos estrategias: ráfaga controlada frente a cola con pausa fija o aleatoria dentro de un rango.
- Criterio de salida: ritmo máximo sostenido sin errores de WhatsApp durante 30 minutos.

### Fase 4: alternativa (H7)
- Medir la carga inicial sin ON_DEMAND.
- Si la cobertura es suficiente, la carga bajo demanda se reduce a chats concretos que el usuario abre.

### Fase 5: diseño final y empaquetado
- Estrategia elegida, con justificación basada en los experimentos.
- Cambios mínimos en el fork de Baileys, con tests.
- Documento para la comunidad con evidencia, sin datos personales ni números de teléfono reales.

## Criterios de decisión

- Se elige la estrategia con mayor cobertura de chats recientes **sin errores de WhatsApp**.
- Empate: la que menos peticiones necesita.
- Si ninguna supera el 80 % de cobertura en los chats recientes, se documenta el límite en vez de forzar un parche.

## Entregables

1. Este plan.
2. Informes de las cuatro investigaciones (`investigacion-*.md`, `deep-research-historial-vanguardia-*.md`).
3. Registro de experimentos.
4. Propuesta de estrategia con evidencia.
5. Fork de Baileys (solo si la estrategia lo requiere y el usuario lo aprueba).

## Resultados (2026-12-06, tarde)

Experimentos sobre una copia de la sesión, fuera del repo (`~/mcg-experimentos/exp7`), con una sola petición ON_DEMAND por prueba:

| Versión | Unidad del cursor | Resultado |
|---------|-------------------|-----------|
| Baileys 6.17.16 (gateway actual) | ms | Timeout, sin respuesta |
| Baileys 6.17.16 (gateway actual) | s | Timeout, sin respuesta |
| Baileys 7.1.1 (copia aislada) | s | Respuesta ON_DEMAND (tipo 6) con 50 mensajes en < 2 s |
| Baileys 7.1.1 (copia aislada) | ms | Respuesta ON_DEMAND (tipo 6) con 50 mensajes en < 2 s |

Conclusión: la causa es la versión 6.17.16, no la unidad del timestamp. H1 descartada; H-versión confirmada en la prueba aislada.

Decisión: actualizar el gateway a Baileys 7.1.1 y verificar con el gateway real.
