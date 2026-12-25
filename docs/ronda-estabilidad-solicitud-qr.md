# Solicitud de escaneo de QR (C4 de la ronda de estabilidad)

Estado: **preparado, no ejecutado**. Nada de esto se ha probado con un QR real. El escaneo lo hace el usuario a las 7:30 am
(Bogotá). Durante la ronda no se ha escaneado QR, no se ha enviado ningún mensaje de WhatsApp a contactos reales y no se
ha reiniciado el gateway vivo de la cuenta A.

Rama: `ronda/estabilidad-2026-12-25`. Registro completo: `docs/ronda-estabilidad-log.md`.

## Qué está listo (verificado en pruebas, no en WhatsApp real)

| Área | Cambio | Dónde | Verificación |
|---|---|---|---|
| Baileys 7.3.0 | Clasificación de desconexiones: `conflict` solo confirma desvinculación si es `device_removed`; código 516 ya no borra la sesión | `apps/gateway-baileys/src/socket.ts` | `test/vault.test.ts`, `test/socket-reconexion.test.ts` |
| Reconexión | Backoff 1 s → 30 s sin tope de intentos, reinicio al abrir; 440 (`replaced`) detiene el proceso con `gateway.connection_replaced_stop` en vez de entrar en bucle | `socket.ts` | `test/socket-reconexion.test.ts` (los casos de backoff fallan en el código anterior) |
| Identidad LID | Se usa `remoteJidAlt` / `participantAlt` antes que el mapa interno de Baileys | `lid-resolution.ts` | `test/lid-resolution.test.ts` |
| Envíos | Pacing 1.5–4 s, disyuntor 30 min con 429/403, tope diario (`GATEWAY_DAILY_SEND_CAP`, 300 por defecto, decisión a confirmar) | `send-guard.ts` | `test/send-guard.test.ts`, `channel.test.ts` |
| Operación | `/health/live`, `/health/ready` (503 sin conexión), `/api/gateway/metrics` (con token de control) | `server.ts`, `metricas.ts` | `test/salud-metricas.test.ts` |
| Mensajes en vivo (web) | El webhook del gateway usa el mismo sumidero que la nube: la interfaz recibe `message.created` y `message.reordered` de Baileys (antes no recibía avisos). Commit `c7c8d94` | `apps/web/src/app/api/webhooks/baileys-gateway/route.ts` | `route-realtime.test.ts`, `route.test.ts` (12 pruebas), `apps/web` completo (594) |
| Orden en vivo | Un mensaje que llega fuera de orden recibe la misma posición que en el historial y avisa con `message.reordered`. Commit `349494c` | `packages/core/src/use-cases/colocacion.ts`, `messaging.ts` | `sincronizacion-determinista.test.ts` (58, E1 incluido), `ingesta-vivo-colocacion.test.ts`, `realtime-sse.test.ts` |
| Suite | `pnpm test` (21 de 21 tareas), `typecheck` y `lint` (25 de 25) en verde. Commit `30bdbbf` para E11 | monorepo | `~/.cache/mcg-work/ronda-2026-12-25/c2-final2/` |

Todo lo anterior está en commits de la rama. **El gateway vivo de la cuenta A (pid 857810) sigue ejecutando el código
anterior** hasta que se reinicie. El cambio de comportamiento (440, 516, backoff) solo entra en vigor tras el reinicio.

## Qué debe comprobar el escaneo

1. **Vinculación nueva.** Tras escanear, el estado pasa a conectado en `/health/ready` (200) y en la web. Ningún error
   `gateway.connection_replaced_stop` ni `401` en `gateway.log` durante los primeros 2 minutos.
2. **Ciclo del QR.** El visor regenera la imagen cada 5 s (`MCG_QR_INTERVALO`). Confirmar que el QR nuevo sustituye al
   caducado y que `mostrar-qr.sh --estado` indica "vinculado" al terminar.
3. **Persistencia.** Tras la vinculación, reiniciar con `gateway-control.sh restart` y comprobar que entra sin QR
   (sesión guardada en el vault cifrado).
4. **Captura de primera conexión.** Con la sesión sin vincular comienza la captura (`raw_capture.*` en el log). Cerrarla
   solo con `gateway-control.sh capture-close` y con operador (`MCG_OPERATOR`). No cierra por silencio.
5. **Mensajes de prueba (opcional y solo al número de prueba).** Si se quiere, enviar un mensaje de prueba al número
   documentado en la memoria del proyecto (`project-numero-prueba-e2e`) y confirmar que aparece con estado `sent`.
   Ningún otro destinatario.
6. **LID.** Si entra un mensaje de un contacto `@lid`, confirmar que en la bandeja aparece con el número de teléfono
   (no con el identificador LID).

## Comando exacto

```bash
cd /home/airhon/Proyectos/multi_chat_gateway
# 1) Reiniciar el gateway para que use el código de esta rama (ver decisión de confirmación 1)
apps/gateway-baileys/scripts/gateway-control.sh restart
# 2) Abrir el visor del QR (página local que se recarga sola)
apps/gateway-baileys/scripts/mostrar-qr.sh
# 3) Estado del visor y de la vinculación
apps/gateway-baileys/scripts/mostrar-qr.sh --estado
# 4) Al terminar, parar el visor y borrar las imágenes
apps/gateway-baileys/scripts/mostrar-qr.sh --parar
```

El token de la ruta del QR se lee de `apps/gateway-baileys/data/qr-token` (0600). No se imprime.

## Lo que el usuario debe confirmar antes de escanear

1. **Reinicio del gateway de la cuenta A.** Ejecuta código anterior. El reinicio lo desconecta un momento y aplica
   la rama. Si prefiere no reiniciarlo, el escaneo se hace contra el código viejo y no prueba nada de esta ronda.
2. **Qué cuenta se vincula.** Si el QR es para la cuenta A ya vinculada, primero hay que desvincularla desde el
   teléfono; si es una cuenta nueva, confirmar cuál. Una vinculación sobre una sesión activa dispara el 440 y el
   proceso se detiene (comportamiento esperado, no un fallo).
3. **Tope diario de 300 envíos.** Valor propuesto por el director, no aprobado por el usuario.
4. **Número de prueba.** Confirmar si se envía el mensaje del paso 5 o no.
5. **Cierre de la captura.** Confirmar si la captura de primera conexión se cierra tras el escaneo o se deja abierta.
6. **Ver el aviso en vivo en la web.** Tras vincular, un mensaje entrante de prueba (solo del número de prueba) debe aparecer
   en la conversación sin recargar la página. Esto ya está en pruebas, pero no se ha visto en el navegador.
7. **Respuesta de IA para Baileys (decisión pendiente, D-s2-2).** Hoy la ruta de Baileys no activa `ensureMockJobs`, a
   diferencia de la nube. Confirmar que se mantiene así.
8. **Criterio R3 (decisión pendiente, D-s2-4).** El usuario debe decidir si el hueco de mensajes del 11 al 18 de diciembre
   cuenta como histórico permanente (recomendación del director). Sin esa decisión, C3 queda parcial y la misión no se
   cierra.

## Lo que no está verificado

- El flujo de QR real (generación, caducidad y vinculación) no se ha probado en esta ronda. Lo cubren solo las pruebas
  unitarias de token y visor.
- El comportamiento de 440 y 516 con WhatsApp real no está comprobado; la clasificación se hizo leyendo el código de
  Baileys 7.3.0 y se verificó con pruebas unitarias.
- El backoff de reconexión no se ha medido con un corte de red real.
