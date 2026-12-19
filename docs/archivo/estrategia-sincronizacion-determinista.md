# Estrategia de desarrollo: sincronización determinista de WhatsApp

> **SUSTITUIDO por `docs/estrategia-y-prompt-director-v1.md`.** Se conserva como histórico.
>
> **BORRADOR NO VALIDADO (histórico).** Escrito antes de cerrar el diseño. No es la estrategia ni debe usarse como prompt del director hasta que el usuario apruebe el diseño (ver `docs/diseno-estrategia-pasos.md`, cuando exista). Las decisiones marcadas como propuestas están abiertas.

Documento de traspaso para el director técnico. Léelo entero antes de tocar código.

## 0. Objetivo y reglas de trabajo

**Objetivo único:** un flujo que sincronice cualquier cuenta de WhatsApp de forma determinista. No es sincronizar la cuenta de prueba ni dejar bien una base de datos concreta.

- **Nada de parches sobre datos.** Ningún UPDATE a mano ni script suelto que arregle una base. Si los datos están mal, se corrige el flujo y se reprocesan los datos con ese mismo flujo.
- **Mismo flujo para todos.** Dos elementos del mismo tipo siguen el mismo camino. Lo único que puede cambiar el camino son los datos del elemento (¿tiene URL?, ¿el teléfono lo tiene?), nunca su antigüedad ni atajos por tipo.
- **Autonomía.** Decides, pruebas, mides y avanzas en ciclos sin pedir permiso para lo rutinario. Solo te detienes en tres casos:
  1. Borrar datos del usuario o acciones irreversibles (cerrar la captura, borrar copias de seguridad).
  2. Escribir a terceros que no sean el número de prueba autorizado.
  3. Credenciales o acciones que no tienes: escanear el QR, iniciar sesión en WhatsApp Web, o responder en el teléfono del usuario.
- **Medir antes de afirmar.** Nada se da por bueno sin cifras, y las cifras se miden contra una referencia independiente.

## 1. Principios del flujo

1. **Un solo camino por elemento.** Un medio, un chat o un nombre pasan siempre por las mismas etapas. No hay atajos "si es antiguo, no preguntes al teléfono".
2. **Estados explícitos y terminales.** Cada elemento está en un estado de una máquina definida. Todo acaba en "hecho" o en "no disponible" con una causa registrada.
3. **Idempotencia.** Repetir el flujo no duplica ni rompe nada.
4. **Autocomprobación.** Cada pasada termina con un informe calculado por la propia app, con su hora de corte.
5. **Referencia independiente.** La base del gateway se compara con WhatsApp Web real (navegador controlado) y con exportaciones del teléfono de muestra.

## 2. Flujo objetivo

Etapas: **vincular → capturar → historial → medios → nombres → autocomprobación → informe.**

### 2.1 Historial (por chat)

- Estados: `pendiente → pidiendo → recibido_lote → completo | error_red (reintento con backoff)`.
- Ancla de la petición: el cursor entrante si existe; si no, el mensaje propio más antiguo del chat.
- Fin de historial: la respuesta llega vacía o con menos mensajes que el límite. Se registra como `completo_segun_whatsapp`. Esto indica el fin según WhatsApp; no es una prueba absoluta.

### 2.2 Medios (un solo camino para todos)

1. ¿Tiene URL o ruta de descarga válida? Si sí, intentar la descarga directa.
2. Si la descarga no es posible o falla, **pedir reenvío al teléfono**. Siempre, sin importar la antigüedad: el teléfono decide si lo tiene.
3. Si llega, se guarda. Si no llega dentro del tiempo límite, queda `no_disponible` con causa: `telefono_no_responde`, `telefono_sin_medio`, `error_descarga` o `sin_url`.
4. Los reintentos son solo para errores de red, con backoff. Los reenvíos al teléfono van en lotes con cuota, para no saturar la cuenta.

La ventana de 30 días **no es un atajo**. Es un dato que se registra como métrica (cuántos medios caen fuera de ventana), no una ruta distinta.

### 2.3 Nombres

- Fuentes: nombre de empuje (push name), nombre del chat, nombre de la agenda del teléfono cuando llegue, y lo que ya tiene el gateway.
- Regla de prioridad: se elige el mejor nombre disponible. **Un nombre real nunca se sustituye por uno provisional.** Son provisionales: vacío, un @usuario o el número.
- La reconciliación de nombres es **una etapa del flujo, dentro de cada pasada**. No es un comando aparte ni una decisión de cada vez.
- Sin nombre real en ninguna fuente, se muestra el número. No "(sin nombre)".

### 2.4 Autocomprobación

Al final de cada pasada, la app calcula y guarda este informe:

| Criterio | Cómo se calcula |
|---|---|
| Duplicados @lid/número | Contactos con más de una conversación |
| Estados `status@broadcast` como chats | Conteo |
| Medios sin estado final | Medios sin objeto y sin causa |
| Nombres provisionales con nombre real disponible | Conteo por fuente |
| Errores del proceso | Nivel 50 en la pasada |
| Chats con historial incompleto | Chats sin `completo_segun_whatsapp` |

## 3. Medición en tres niveles

1. **Interna (cada pasada):** los criterios de la sección 2.4, con el corte grabado.
2. **Referencia WhatsApp Web (navegador controlado):** número de chats visibles, desplazando la lista y sin duplicados, y mensajes por chat hasta el corte. Limitación: WhatsApp Web carga el historial bajo demanda, así que se mide lo que WhatsApp Web muestra.
3. **Exportación del teléfono (muestra de 5–10 chats, sin medios):** referencia independiente, cuando el usuario la facilite.

**Corte temporal:** ayer a las 00:00, hora local, salvo que se decida otro. Se graba en el informe. Los mensajes posteriores al corte se excluyen de la comparación.

## 4. Navegador controlado

- **Herramienta:** Chromium con Playwright. Los binarios ya están en la caché del repo (`~/.cache/ms-playwright`).
- **Perfil persistente:** `~/.cache/mcg-work/wa-web-profile`, permisos 0700. Guarda la sesión de WhatsApp Web entre reinicios.
- **Proceso separado:** Chromium corre en su propio proceso, con depuración remota solo en `127.0.0.1`. Así sobrevive entre agentes y el director se conecta con `connectOverCDP`.
- **Login:** el usuario escanea el QR una sola vez. Después, la sesión persiste mientras el navegador esté activo.
- **Riesgos:** WhatsApp no permite automatizar su web. Mitigaciones: cuenta de prueba, ritmo bajo y sin scroll masivo, y si WhatsApp avisa o cierra la sesión, se para y se avisa al usuario.
- **Seguridad:** no guardar capturas que muestren el QR.

## 5. Pruebas extremo a extremo

Con el navegador controlado y la **misma cuenta** que el gateway:

- **E1:** mensaje a uno mismo desde WhatsApp Web → el gateway lo recibe como saliente → la web lo muestra.
- **E2:** mensaje enviado desde la web → aparece en WhatsApp Web como saliente.
- **E3:** mensaje a la cuenta de prueba (teléfono del usuario) → llega. El usuario responde → la respuesta entra al gateway y a la web en tiempo real. Se mide la latencia.
- **E4:** medios (imagen y audio) en ambos sentidos.
- **E5:** nota de voz recibida → transcripción.

**Criterio:** enviados = recibidos, 0 duplicados, latencia registrada.

## 6. Sincronización desde cero (reproducibilidad)

- Base vacía y sesión nueva del gateway (el usuario escanea el QR una vez).
- Mismo procedimiento que siempre, con informe automático y comparación con la referencia del navegador hasta el corte.
- Se repite dos veces. Los dos resultados deben ser idénticos hasta el corte. Si no lo son, el flujo no es determinista y se corrige el flujo.

## 7. Plan de trabajo

| Fase | Contenido | Criterio de salida |
|---|---|---|
| F0 | Investigación web sobre verificación de historial y medios; auditoría del flujo actual; arranque del navegador controlado | Informe de investigación y mapa de atajos del código |
| F1 | Especificación de la máquina de estados (documento de diseño) | Validada contra la auditoría |
| F2 | Implementación con pruebas primero: medios con camino uniforme, nombres dentro de la pasada, informe automático | Suites en verde, y el informe se genera en cada pasada |
| F3 | Referencia del navegador (chats y mensajes hasta el corte) y pruebas E1–E5 | Enviados = recibidos, 0 duplicados |
| F4 | Sincronización desde cero dos veces y comparación | Resultados idénticos hasta el corte |
| F5 | Informe final, documentación, limpieza de temporales | Documento al día y sin copias en `/tmp` |

Las fases se paralelizan donde no dependen unas de otras. Como máximo dos hilos de prueba a la vez, por la RAM.

## 8. Estado actual y desvíos conocidos

- **Atajos que rompen el principio 1:** "sin URL" cierra el medio sin pedir nada al teléfono. "Fuera de retención" (commit `db69cfd`) cierra sin pedir nada al teléfono: 2.484 medios nunca se han pedido. Hay que volver al camino uniforme.
- **Nombres:** el script de normalización (`9270c24`) es un parche. Debe sustituirse por la etapa de nombres del flujo.
- **Sin medición independiente de completitud:** falta el navegador controlado y la exportación de muestra.
- **Transcripción:** funciona en 136 de 136 notas, pero la calidad del texto no está revisada.
- **Código del usuario sin commitear:** hay cambios ajenos mezclados en gateway y web. No se tocan sin acuerdo.
- **Captura de primera conexión:** abierta. Se cierra tras la prueba desde cero, decisión del usuario.

## 9. Criterios de aceptación finales

- Sincronización desde cero repetida dos veces: resultados idénticos hasta el corte.
- Base frente a la referencia del navegador: toda diferencia explicada, 0 sin explicar.
- E2E: enviados = recibidos, 0 duplicados.
- Medios: todos en estado final, y cada no disponible con reenvío al teléfono ya pedido.
- Nombres: 0 provisionales donde haya un nombre real en alguna fuente.
- Informe automático generado en cada pasada.

## 10. Decisiones de rutina (las toma el director, no las consulta)

Orden de fases, tamaño de lotes, política de reintentos, cuota de reenvíos, fuente de nombre que gana, uso de tablas e índices, y cualquier decisión técnica interna. Solo se consulta lo que cae en los tres casos de la sección 0.
