# Fase 1: diagnóstico de orden y lectura

- Fecha: 2026-12-19. Rama: feat/motor-agentes-mcp. Commit base: e3ffae3.
- Corte temporal (D5): 2026-12-18 00:00, hora local (UTC−5).
- No se escribió en la base viva ni en la captura. Los diagnósticos se hicieron sobre copias. Las lecturas pesadas las hicieron sub-agentes; sus informes completos están en `~/.cache/mcg-work/informes/`.

## Resumen

- El gateway está vinculado desde las 11:01:52 (hora local). La identidad se creó desde cero con un solo QR (D13).
- La captura nueva tiene 2.532 registros y 0 fallos, y ya contiene el historial (D12).
- El orden de la bandeja es un problema de datos, no de ordenación: `last_message_at` es NULL en 501 de 504 conversaciones, porque el historial nunca lo actualiza (D8).
- La lista de WhatsApp Web se puede leer con selectores estables, pero solo se vieron 24 filas. El orden completo queda para la fase 4.

## (a) Auditoría y causas

Fuente: `~/.cache/mcg-work/informes/resumen-auditoria-20261219.md` (texto literal del sub-agente acd67dd1da7250f52). Esta numeración es la de la auditoría, distinta de los criterios C1–C10 de la misión; aquí se llaman CA1 a CA6.

| Causa | Qué pasa | Dónde |
|---|---|---|
| CA1 | Un medio fuera de la retención de 30 días se cierra sin pedir reenvío al teléfono. Contradice D1. | service.ts:786-789 |
| CA2 | Un medio sin URL de descarga se cierra sin reenvío. Contradice D1. | service.ts:778-781 |
| CA3 | Solo los errores 403, 404 y 410 piden reenvío; el resto acaba en error. | service.ts:111, 799, 1009-1015, 1029-1036 |
| CA4 | Un fallo de infraestructura no deja estado final y vuelve a pendiente. | store.ts:227-233, service.ts:1000-1007 |
| CA5 | Un chat sin ancla entrante pasa a completo sin recorrer el historial. Contradice D3. | service.ts:505-506, 557-561 |
| CA6 | Dos reglas de nombre distintas: el contacto gana el primer nombre real y el chat gana el último. Contradice D2. | contact-completion.ts:26 y repositories.ts:180 |

Otros hallazgos de la auditoría: los estados `status@broadcast` se descartan antes de crear el chat (service.ts:347-355), lo que cumple D4 pero sin contador. El comentario de socket.ts:371 dice que el cursor va en milisegundos y es incorrecto (ver D27 más abajo).

## (b) Orden de la bandeja (D8)

Fuente: `~/.cache/mcg-work/informes/diagnostico-d8-20261219.md` (texto literal del agente ab1e51700a5fa93d5). Base: copia previa al reinicio.

- Cifras: 504 conversaciones y 21.305 mensajes. `last_message_at` es NULL en 501 (99,4 %). Solo 3 tienen valor: 2 coinciden con el último mensaje real y 1 (ec9947e7) va 5,69 h desfasada.
- Mecanismo: solo el camino de tiempo real escribe `last_message_at` (messaging.ts:426). El historial pasa por `planHistoryInTx` (history.ts:213), que no lo actualiza, y `createHistoryConversation` (history.ts:284) crea la conversación con NULL. Según el informe, `greatest()` en history-repo.ts:209 no tiene llamadas.
- Ensayo en copia con ROLLBACK: NULL 501 a 0; diferencias 1 a 0; pares desordenados 61,5 % a 0 %; top-10 de la bandeja 3/10 a 10/10.
- Contrato que hay que fijar en F3: history.ts:79 dice que el historial puede avanzar `lastMessageAt`, solo hacia delante. Dos pruebas (`history-ingest.test.ts` e `historical-ingest.test.ts`) dicen lo contrario. Se fija en el diseño de F2: el historial avanza la hora, sin tocar no leídos ni la IA.

## (c) Navegador: selectores de lectura

Fuente: `~/.cache/mcg-work/informes/navegador-lista-20261219.md` (agente a457325345a0f4167). Conexión por CDP en 127.0.0.1:9223 sin cerrar el navegador.

- Contenedor de la lista: `#pane-side` (es el único que se desplaza).
- Filas: `[data-testid="chat-list"] [role="row"]`.
- Hora de la última actividad: `[data-testid="chat-list-timestamp"]`, solo texto, sin atributo legible. Formatos: `H:MM a.m.` (hoy), `Ayer`, día de la semana en minúsculas (esta semana) y `dd/mm/aaaa` (antes).
- Orden: descendente en general, pero no estricto. En las 24 filas vistas hay 2 excepciones con hora de hoy (posiciones 16 y 22).
- Cifras: 7 filas visibles sin desplazar; 24 filas distintas tras 2 desplazamientos de 453 px con pausa de 3 s.
- Los mensajes de un chat no se leyeron a propósito: abrir un chat marca sus mensajes como leídos (D6 y D7).
- Diálogos: se leyeron dos. Uno anuncia las llamadas en WhatsApp Web. El otro pide permiso de notificaciones, con los botones «Continuar» y «Ahora no». Ninguno es restricción, aviso ni cierre de sesión. No se pulsó nada. En `estado.log` (16:19:13 UTC): `sesion_iniciada`, `qr_visible=false`.

## (d) Comprobaciones de la misión

- **D11 (TMPDIR).** Node y pnpm usan `~/.cache/mcg-work/tmp` como directorio temporal. `/tmp` es tmpfs (RAM). El gateway no lo respetaba: su tsx escribía en `/tmp/tsx-1000/2886767.pipe`. Corregido en ef87698. Tras el reinicio: TMPDIR en 3 de 3 procesos del gateway y 0 ficheros nuevos en `/tmp/tsx-1000`.
- **D12 (la captura contiene el historial).** Captura `2026-12-19-primera-conexion`: 2.532 registros y 0 fallos. Eventos: `messaging-history.set` 483, `messaging-history.status` 2, `messages.upsert` 522, `chats.update` 82, `contacts.upsert` 690.
- **D13 (identidad desde cero).** Baileys crea las credenciales cuando no hay sesión (`sessions/<gatewayId>/creds.json`). El QR sale de `GET /api/gateway/qr`. El enlace con el canal de la web se guarda en `data/gateway.json` (appUrl, gatewayId, organizationId, channelId y secretos) y se conserva. Se hizo un escaneo; el gateway quedó vinculado a las 11:01:52. No hubo rechazo por límite de dispositivos, y los diálogos leídos no muestran ninguno.
- **Cursor del historial (D3 y D27).** Unidad: segundos. Código: `history/service.ts:575`. En el log hay 1.759 peticiones de historial, todas con `cursorUnit` s. El comentario de `socket.ts:371` que dice milisegundos es incorrecto. Corrección y prueba en F3.
- **Scripts de un solo uso (D9).** Inventario y destino en `docs/diseno-pipeline.md` (fase 2). El script de reinicio `scripts/operacion/reiniciar-conversaciones.mjs` se elimina al terminar F3 (D28).
- **Documentos (D29).** 52 dudosos: 13 archivados y 39 mantenidos. Ver `docs/archivo/README.md`.
- **Reconstrucción de informes (D35).** Los tres informes perdidos se recuperaron como texto literal de las transcripciones. Registro: `~/.cache/mcg-work/informes/reconstruccion-20261219.md`.

## Entregable en tres columnas

| Verificado (con cifra) | No verificado (con motivo) | Pendiente humano (texto exacto) |
|---|---|---|
| Vinculación del gateway a las 11:01:52 (primer latido conectado; `creds.json` con `me.id` a las 11:01:42). | Número total de chats en WhatsApp Web: la lista está virtualizada y solo se vieron 24 filas. | — |
| Captura `2026-12-19-primera-conexion`: 2.532 registros, 0 fallos, historial presente (`messaging-history.set` 483). | Orden completo de la lista de WhatsApp Web: falta recorrerla. Se hará en la fase 4 (D44 quitó la limitación de scroll). | "Responder en el teléfono los mensajes de prueba (C6)." (no bloqueante) |
| D8: `last_message_at` NULL en 501 de 504 conversaciones. Ensayo en copia: NULL 501 a 0; pares desordenados 61,5 % a 0 %. | Causa de las 2 filas fuera de orden (posiciones 16 y 22): las etiquetas de la lista no dan hora. | "Decidir si se cierran las capturas de primera conexión (2026-12-18-primera-conexion y 2026-12-19-primera-conexion)." (no bloqueante) |
| Cursor del historial en segundos: 1.759 peticiones, todas con `cursorUnit` s (D27). | Efecto real del cursor en WhatsApp: la medición "1–2 frente a 47–50 mensajes" citada en `history/service.ts:573-574` no tiene informe localizado. Se repetirá en la fase 4. | "Revisar los commits locales de hoy (sin push)." (no bloqueante) |
| D11: Node y pnpm respetan TMPDIR; gateway corregido (ef87698); 0 ficheros nuevos en `/tmp/tsx-1000` tras el reinicio. | Límite de dispositivos de WhatsApp: no se conoce el máximo; solo se sabe que no hubo rechazo. | — |
| Auditoría: causas CA1 a CA6 con archivo y línea (texto literal del informe). | Medios fuera de la retención de 30 días: la cifra de 2.484 solo aparece en `docs/archivo/` y no se ha comprobado en la base. | — |
| Selectores del navegador: contenedor `#pane-side`, filas, hora y formatos. Dos diálogos leídos, sin restricción. | Mensajes de un chat abierto: no se leyeron a propósito, porque abrir un chat los marca como leídos. | — |

## Qué queda para las fases siguientes

- F2: `docs/diseno-pipeline.md` (en curso).
- F3: implementación con pruebas, en el orden de la misión.
- F4: replay de la captura dos veces con base vacía, y comparación con WhatsApp Web en modo lectura.
- F5: prueba de extremo a extremo (2 mensajes a la propia cuenta y 2 al número de prueba autorizado).
- F6: informe final y limpieza de `~/.cache/mcg-work/`.
