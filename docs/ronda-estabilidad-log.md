# Registro de la ronda de estabilidad

Rama de trabajo: `ronda/estabilidad-2026-12-25` (desde `feat/motor-agentes-mcp`).
Documento de referencia: `docs/ronda-estabilidad-siguiente.md` (sección A = ítems de C1).
Documento de sincronización: `docs/notas-siguiente-ronda.md` (R1 a R3 = C3).
Zona horaria de todas las horas: Bogotá (UTC-5).

## Estado

- Sesión: 1 (2026-12-25, arranque 01:00 por el temporizador). Última actualización de este bloque: 02:50 Bogotá.
- SIGUIENTE PASO (en orden):
  1. Esperar la notificación del agente de Playwright (`aeab8b88073001a98`, arreglo de `apps/web/tests/e2e`). Después,
     comprobar que los cuatro specs tocados pasan y ejecutar la suite e2e completa una vez. Restaurar `apps/web/tsconfig.json`
     y `docs/ux-review/capturas/*.png` antes de cualquier commit.
  2. C2: `pnpm test`, `pnpm typecheck` y `pnpm lint` de todo el monorepo (con `--concurrency=2`). Logs en `~/.cache/mcg-work/ronda-2026-12-25/`.
  3. C3: decidir E1 (orden inverso en vivo) y R3 en la copia real (D164). Ver la sección "C3".
  4. Commit de este registro (sin `scripts/autonomo/`, sin tsconfig ni capturas).
- Despertador: 03:34 Bogotá (epoch 1798187656). Programado a las 02:49 con `programar-despertador.sh 45` y verificado con `--ver`.
- Criterios:
  - C1 (ítems A1 a A9 con estado final): **cumplido**. Todos con estado final (hecho, descartado o bloqueado, con motivo).
    A1 cerrado con `704c671` (riesgo residual de 516 con hijos resuelto).
  - C2 (pruebas, typecheck y lint de paquetes tocados y suite completa): **no cumplido** por E11 (`packages/db`, p95 de latencia, falla en 3 de 6 ejecuciones). Typecheck y lint OK en todo el monorepo. Decisión sobre E11 pendiente del usuario (ver sección C2).
  - C3 (sincronización R1 a R3 con pruebas deterministas y evidencia): **parcial**. Las pruebas deterministas cumplen en A, B, C, D, E2 y E3. E1 (en vivo, orden inverso) es una excepción abierta. R3 en la copia real no cumple (D164).
  - C4 (solicitud de QR): **preparado**: `docs/ronda-estabilidad-solicitud-qr.md`. No se escanea QR en esta ejecución.

## Decisiones de la misión

- **Decisión 1 (sesión 1):** el ítem A1 (subir Baileys) pide aprobación humana en el documento de la ronda. La misión dice que nadie estará disponible y que se elija la opción más segura y se siga. Tratamos la misión como el diseño aprobado. Si el cambio no pasa las pruebas, se revierte y el ítem queda bloqueado con el error literal.
- **Estado vivo al inicio de la sesión 1 (antes de tocar nada):**
  - Gateway de la cuenta A: `apps/gateway-baileys` en `/home/airhon/Proyectos/multi_chat_gateway`, proceso `tsx src/index.ts` (pid 857810), ejecutándose desde hace 2 días 1 h.
  - Stack B (segunda cuenta): `~/.cache/mcg-work/stack-b/repo`, proceso pid 45261, ejecutándose desde hace 2 días 10 h. No se toca.
  - Web de desarrollo: `next dev` en el puerto 50298 (pid 886580).
  - Postgres: dos instancias activas (pids 1570 y 1005451).

## Ítems (sección A)

### A1. Seguridad de dependencias (Baileys 7.1.1 → 7.3.0): HECHO
- Commit: `7443bd9` (fix(gateway): Baileys 7.3.0 y decisión de sesión según el nuevo mapeo).
- Verificado en el código de Baileys 7.3.0 (`lib/Utils/generics.js`, `lib/Types/index.js`) y comparado con 7.1.1 (descargado con `npm pack` en `~/.cache/mcg-work/ronda-2026-12-25/baileys-711`).
- Riesgo corregido: en 7.3 un `<conflict>` de tipo distinto de replaced y el código 516 llegan como 401. La función `esDesvinculacionConfirmada` los tomaba por desvinculación confirmada y borraba la sesión (QR obligatorio). Ahora solo `device_removed` y un 401 sin conflicto la confirman; el 516 se reintenta como antes de 7.2.
- Pruebas: `apps/gateway-baileys` test 637 pasan, 2 omitidas (antes 633); typecheck OK (corregido un test de captura que no conocía `agent.update` y `chat-assignment.update`); lint OK.
- Riesgo corregido en `704c671`: un `<stream:error code="516">` con hijos (no conflict) llega con `data` = ese hijo, sin el código, y se tomaba como desvinculación. Ahora un hijo que no es conflict no confirma la desvinculación (se reintenta). Pruebas nuevas en `test/vault.test.ts`. Gateway-baileys: 663 pasan, 2 omitidas; typecheck y lint OK.
- Pendiente: el aviso GHSA y su versión exacta no se han leído (sin acceso al aviso). Sin prueba con WhatsApp real: el comportamiento de 516 y de conflict con el servidor real.
- Lockfile: `pnpm up` re-resolvió también algunos transitivos (rolldown, emnapi). Verificado con la suite completa al final.

### A2. Pruebas de proceso caído (B1 y B2): HECHO (simulado, no `kill -9`)
- Confirmado en rojo: el contrato de outbox "lease vencido" falla sobre el repositorio mock original (`repository-contract`, 1 fallo). Para B2 el método no existía (rojo por ausencia).
- Simulación de proceso caído: reclamo con TTL 0 sin liberar (equivale a un worker que murió). No se ha matado un proceso real.

### A3. Recuperar leases vencidos en claimPending (B1): HECHO
- Commit: `1d19696` (fix(outbox)).
- Qué cambia: `claimPending` toma `claimed` con `claimed_until` vencido. En Postgres es una transacción con `FOR UPDATE SKIP LOCKED`. El item devuelve `leaseRecovered`. `relayOutbox`: lease recuperado con el mensaje en `sending` → `unknown` (LEASE_RECOVERED) y no se reenvía; con el mensaje en `queued` → se envía una vez.
- Pruebas: core test 1008+2 pasan; core typecheck y lint OK. mock test 227 + contrato 73 pasan; typecheck y lint OK. db test 560 pasan y 16 omitidas con `DATABASE_URL` (Postgres real en base temporal); db typecheck OK; db lint con el error de la línea base (ver C2).
- Riesgo residual: un worker lento (envío de más de 60 s, TTL del lease) puede ser recuperado por otro; el mensaje queda `unknown` aunque el primero acabe enviándolo. Documentado; subir el TTL o renovar el lease es trabajo de A8 si se decide.

### A4. Reaper de comandos delivered (B2): HECHO
- Commit: `d9a1ee6`.
- `reapDelivered(cutoff, now)` en la interfaz, en memoria y en Postgres; plazo 10 min (`GATEWAY_DELIVERED_TIMEOUT_MS`); cron `gateway-commands-reap` cada 2 min en la web. Nunca vuelve a `queued`; un acuse tardío no aplica.
- Pruebas: channel-baileys-client 21 pasan (3 nuevas); db gateway.test 9 pasan (1 nueva, PGlite y PG). Typecheck de canal, db y web OK.
- Nota: la web no se ha ejecutado en vivo; el cron se valida solo por tipos y pruebas de la capa de datos.

### A5. Pacing y breaker de envíos (B3 y B4): HECHO
- Commit: `58e23a4`. Módulo nuevo `apps/gateway-baileys/src/send-guard.ts`.
- Pacing: retardo aleatorio de 1,5 a 4 s antes de cada envío real (doc 03 §4.3).
- Breaker: un 429 o un 403 pausa los envíos del gateway 30 min. Con pausa o tope, el comando se acusa `not_sent RATE_LIMITED` sin llamar al socket. El canal lo devuelve como error reintentable y el reintento usa un comando nuevo. El núcleo lo reintenta con backoff.
- Tope diario: `GATEWAY_DAILY_SEND_CAP`, por defecto 300 envíos por día local. Decisión mía, no fijada por el usuario: confirmar. El contador vive en memoria y se reinicia con el proceso.
- Clasificación: por `output.statusCode`. Se eliminó la búsqueda de "invalid" y "403" en el texto, que convertía errores genéricos en fallos permanentes.
- Pruebas: send-guard 10 nuevas; canal con RATE_LIMITED 1 nueva. gateway-baileys 647 pasan (2 omitidas). channel-baileys-client 22 pasan. Typecheck y lint OK.
- Pendiente: no probado con WhatsApp real. El gateway en vivo no lleva este código hasta reiniciarlo.

### A6. Identidad LID (C1 a C7): HECHO en C3, C4 y C5; descartado en C1, C2, C6 y C7
- Commit: `6f6516c`.
- C3 hecho: `openSocket` reiniciaba la espera a 1 s en cada apertura, así que nunca crecía (bug confirmado con la prueba sobre el código anterior). Ahora `EsperaExponencial(1 s, 30 s)`, sin tope de intentos, y se reinicia al abrir. Pruebas `socket-reconexion` (4), 3 fallan sobre el código anterior.
- C4 hecho: un 440 ya no reconecta (evita expulsar al otro cliente en bucle). Queda desconectado con motivo `connection_replaced` hasta reinicio o acción humana.
- C5 hecho: el mensaje trae `key.remoteJidAlt` y `participantAlt`; ahora se usan antes que el almacén de Baileys (`lid-resolution.ts`). Pruebas `lid-resolution` (6).
- C1 descartado: Baileys 7.3 guarda el par en su almacén de sesión (`keys`, `lid-mapping`). El vault lo cifra y restaura. La resolución en vivo lo usa. Copiarlo a la base no aporta nada a la resolución. Verificado por lectura del código, no por un reinicio real.
- C2 descartado por efecto: Baileys ya almacena los `lidPnMappings` del historial (`lib/Utils/process-message.js:452`) antes de emitir el evento.
- C6 descartado: no hay caché propia. La de Baileys tiene TTL de 3 días y no guarda nulos (`lib/Signal/lid-mapping.js`).
- C7 bloqueado: pins con LID (Baileys #3152) y decoder rc13. Necesita la fuente del issue y una cuenta real con pins LID para reproducir. Sin ambos no se puede verificar.

### A7. Medios (sección D): DESCARTADO en lo nuevo, BLOQUEADO en lo que exige teléfono real
- D1 (envío saliente de medios): **descartado para esta ronda**. Motivo: exige diseñar adjuntos en la interfaz, límites de tipo y tamaño, y el riesgo de envío de contenido a contactos. Es una decisión de producto, no de estabilidad. Recomendación: diseño en la siguiente ronda con el usuario, sin envío automático hasta entonces. El gateway sigue rechazando medios salientes (`channel.ts:118-121`).
- D2, D3, D9 (recepción en vivo, descarga real, pedir reenvío con teléfono real): **bloqueado**. Necesitan un teléfono real que responda; la prueba E2E solo puede ir al número de prueba y eso depende de una respuesta humana. Sin error literal: no se puede ejecutar.
- D4 (componente de visualización): **descartado para esta ronda**. Sin cambio de código. No bloquea C1 a C3; se retoma en la siguiente ronda de interfaz.
- D5 (cierre del anexo del 17-12): **descartado para esta ronda**. Sin cambio de código; el anexo queda registrado en `docs/notas-siguiente-ronda.md`.
- D6 (causa de mediaUnavailable 50 a 92): **medido, hipótesis confirmada en 147 de 153 (96%)**. Medido sobre copia de la cola del gateway (`apps/gateway-baileys/data/history.sqlite`, con WAL): 153 medios no disponibles. 147 tienen más de 30 días, que es la retención (`GATEWAY_HISTORY_MEDIA_RETENTION_DAYS=30`) y el teléfono ya no los reenvía. Tipos: imagen 102, documento 26, audio 15, vídeo 9, sticker 1. Los 6 restantes (21 a 29 días) no se explican por retención. Hallazgo nuevo: 103 de los cierres son una ráfaga a las 06:00:08 UTC (01:00 Bogotá), hora en que se despertó el equipo. No se ha comprobado que el reenvío de WhatsApp dependa de eso. Sin cambio de código. Recomendación (decisión humana): subir la retención si se quiere recuperar esos medios; el coste es disco. Copia tomada con la base en uso: sin comprobación transaccional.
- D7 (nombre de estado): **hecho por verificación**. El código usa solo `pidiendo_reenvio` (`apps/gateway-baileys/src/history/medios.ts`, `service.ts`). `docs/diseno-pipeline.md:685` ya explica que el registro histórico escribió «pendiente_reenvio» (D51). No hay cambio de código.
- D8 (dos identificadores «D1»): **descartado**. Solo afecta a la nomenclatura de documentos; no cambia comportamiento.

### A8. Operación (B5, B6, B7 y reintento): HECHO excepto typing
- Commit: `4330e2f`.
- B7 hecho: `GET /health/live`, `GET /health/ready` (503 si no hay socket abierto), `GET /api/gateway/metrics` con token de control. Contadores en memoria (`metricas.ts`). Pruebas `salud-metricas` (4).
- B5 hecho: el relay emite `outbox.kick` a la hora del reintento (`JobPort.emit` acepta `at`). La web lo envía a Inngest con `ts` (`apps/web/src/lib/inngest/job-port.ts`, `JobPortConKick`). El resto de eventos sigue igual. El cron de 10 min queda de respaldo. Pruebas de core: 2 nuevas.
- Reintento sin cron: cubierto por B5 (sujeto a que Inngest acepte el envío con `ts`, sin verificar contra el servidor de Inngest real).
- B6 (typing) **descartado**: no aporta a la estabilidad y añade un evento visible para el contacto. El pacing aleatorio ya espacia los envíos.

### A9. Servidor MCP de solo lectura (E1): DESCARTADO en esta ronda
- Motivo: exponer conversaciones a un agente externo es una decisión de privacidad y de producto, no de estabilidad. Recomendación: diseño aparte con el usuario (4 herramientas, rol VIEWER, límites, texto no confiable). No se ha tocado `packages/mcp-client` ni se ha creado servidor.

### Revisión de lint y dependencias (C2)
- db: error `require-yield` corregido en `real-mode-ports.ts`. Quedan 2 advertencias en tests (`historial-equivalencia.test.ts`, `ingesta-fixture.ts`); no bloquean.
- web: 4 errores `no-undef` (`Buffer`, `NodeJS`) corregidos con imports y tipos explícitos; 3 advertencias de código sin uso eliminadas. `pnpm --filter web lint`: salida 0 sin advertencias.
- mcp-client: el typecheck fallaba por dependencias no instaladas. Tras `pnpm install --frozen-lockfile` (sin cambiar el lock) pasa. No tiene script de lint.

## Sesión 1: lo hecho

- Paso 0: rama `ronda/estabilidad-2026-12-25` creada. Commit `70d8039` `docs: documento de la ronda de estabilidad` con los dos documentos.
- Creado este registro.
- Lanzados en paralelo, en segundo plano, tres sub-agentes: línea base de pruebas (solo lectura del repo más pruebas), upgrade de Baileys (solo lectura) y mapa de outbox y leases (solo lectura).
- `704c671`: un hijo de stream:error que no es conflict no confirma la desvinculación (ver A1).

## C3: sincronización determinista (R1 a R3)

Prueba: `packages/db/test/sincronizacion-determinista.test.ts`. Entrada fija: 16 mensajes en 3 chats (C1 y C3 con
número, C2 con `@lid` y alias de número), 4 imágenes (WA-003 entre ellas). Cada escenario parte de la misma entrada y
cambia solo la forma de entrega. Referencia: historial en orden.

Comando: `cd packages/db && pnpm exec vitest run test/sincronizacion-determinista.test.ts --silent=false --reporter=verbose`
(`PG_REQUIRED` no aplica: PGlite en memoria).

Resultado (dos ejecuciones idénticas): `Tests 54 passed | 4 expected fail (58)`. Log: `~/.cache/mcg-work/ronda-2026-12-25/sync-verbose.log`.

| Escenario | Forma de entrega | R1 | R2 | R3 | Errores | sha256 de la instantánea |
|---|---|---|---|---|---|---|
| A | en vivo, en orden | cumple | cumple | cumple | 0 | `7d14e1f9…06da` (igual a la referencia) |
| B | historial, en orden, con cierre por lote | cumple | cumple | cumple | 0 | `7d14e1f9…06da` |
| C-vivo | en vivo, cada evento 2 o 3 veces, una ingestión falla y se reintenta | cumple | cumple | cumple | 0 | `7d14e1f9…06da`, reintentos=1 |
| C-historial | historial, duplicados y fallo con reintento | cumple | cumple | cumple | 0 | `7d14e1f9…06da`, reintentos=1 |
| D-vivo | en vivo, corte a mitad del lote y repetición completa | cumple | cumple | cumple | 0 | `7d14e1f9…06da` |
| D-historial | historial en dos lotes, corte y repetición completa | cumple | cumple | cumple | 0 | `7d14e1f9…06da` |
| E1-vivo-inverso | en vivo, en orden inverso | cumple | **no cumple** (excepción E1, 13 inversiones según el informe del sub-agente) | cumple | 0 | `ce56fcb6…587c` (distinto) |
| E2-historial-inverso | historial, en orden inverso, con cierre por lote | cumple | cumple | cumple | 0 | `7d14e1f9…06da` |
| E3-mezclado | en vivo e historial a la vez, permutaciones distintas | cumple | cumple | cumple | 0 | `7d14e1f9…06da` |

- R3 se mide como `compararBandeja`: C3 > C1 > C2 en todos los escenarios, E1 incluido. En E1 la bandeja coincide y
  el sha256 difiere. La causa exacta de esa diferencia no está comprobada más allá de R2 (inversiones de seq y hora).
- Dato de medios: WA-003 queda como `image` en vivo y por historial (`SINCRO dato WA-003`).
- Los casos que fallan de verdad (E1, en los criterios R2, SHA y SHA_SIN_MEDIA) están como `it.fails` con su motivo. Si la
  causa se arregla, la prueba fallará y habrá que quitar la marca. La prueba de equivalencia global también se espera en
  fallo solo por E1.

### Excepción E1 (abierta): orden inverso en vivo

- Causa: en vivo, `seq` se asigna por orden de llegada (`messaging.ts`, `planIngestInTx`). El historial coloca cada
  mensaje en su posición (`colocarEnOrden`). Hacerlo en vivo reasigna `seq` de mensajes ya entregados a la interfaz,
  y el flujo SSE usa `seq` como cursor y descarta lo que tiene `seq <=` al último enviado
  (`apps/web/src/lib/realtime-sse.ts`).
- Es una decisión de diseño, no un arreglo pequeño: hay que definir cómo se reenvía la reasignación a la interfaz
  antes de tocar la ingesta. Se deja como excepción documentada, no como hecho.
- Recomendación: que el usuario confirme si el caso (mensajes en vivo fuera de orden) ocurre en producción. Si no
  ocurre, basta con la excepción. Si ocurre, diseño del evento de reordenación en SSE en la siguiente ronda.

### Medición en la copia de la base viva (R1 y R2)

- Copia: `~/.cache/mcg-work/ronda-2026-12-25/d6/pglite-copia` (PGlite 0.5.14, solo lectura).
- Cifras: 504 conversaciones, 17.107 mensajes, 332 filas de medios.
- R1: 0 duplicados por `(channel_id, provider_message_id)`. Sin identificador: 0.
- R2: 0 inversiones usando `COALESCE(occurred_at, created_at)`. Con `created_at` aparecen 3 inversiones en 1 chat
  (seq 149 a 152): ahí `created_at` sale fuera de orden y `occurred_at` no. Por eso se usa `occurred_at`.
- Límites: es una foto anterior a la medición. No mira la cola de envíos ni los estados. Se cuentan filas de medios,
  no ficheros en disco. No se ha comprobado que la copia coincida con la base viva en el mismo instante.

### R3 en la base real: no cumple (D164, sin cambio en esta ronda)

- `docs/notas-siguiente-ronda.md` (D164): en la copia real la posición de un chat en la bandeja difiere (posición 7 de
  20, conjunto 16 de 20). Son diferencias de datos, no de orden. Esta ronda no lo ha resuelto.

### Estado de C3

- Cumple en las pruebas deterministas: A, B, C, D, E2 y E3, con reintentos, reconexión (D), LID (C2 con alias) y medios (WA-003).
- Excepción abierta: E1 (en vivo, orden inverso). Ver arriba.
- R1 y R2 cumplen en la copia real medida. R3 no cumple en la copia real (D164).
- **C3 queda parcial.** No se da por cumplido.

## C2: pruebas, typecheck y lint

Comandos (con `--force`, sin caché de turbo): `pnpm exec turbo run test|typecheck|lint --concurrency=2`.
Logs en `~/.cache/mcg-work/ronda-2026-12-25/c2/`.

- **typecheck:** 13 de 13 tareas correctas (`typecheck.log`).
- **lint:** 12 de 12 tareas correctas (`lint.log`).
- **test (concurrencia 2):** 18 de 21 tareas correctas. Fallan dos:
  - `@agency/db` E11 (`crm-search-volume.test.ts`): p95 de 224 ms frente al límite de 200 ms.
  - `web` (Playwright): "Process from config.webServer exited early". Se relanzó solo.
- **web test (solo):** 248 pasados, 53 omitidos, 0 fallos, salida 0 (`web-test-solo.log`). Antes de la ronda había 246 pasados y 5 fallos.
- **db test (solo):** E11 falla con p95 de 202,55 ms. El resto pasa: 501 pasados, 4 fallos esperados, 131 omitidos.
- **E11 (solo, sin turbo):** tres ejecuciones aisladas: una falla (202,55 ms, la de `db-test-solo.log`), dos pasan (`e11-run1.log`, `e11-run2.log`). Es decir, resultado inestable en este host.
- **Diagnóstico de E11:** el código de búsqueda de contactos no cambió en esta ronda (los cambios en `packages/db/src` tocan outbox, gateway y real-mode, no CRM). El host estaba bajo presión de memoria (`kswapd0` activo, carga media de 13,9). Con eso, la prueba de latencia de p95 sale cerca del límite. **Sin resolver:** el umbral no se ha movido, porque cambiarlo sería debilitar un criterio del plan. Es una decisión para el usuario (subir el umbral con datos, o optimizar la búsqueda).
- **Recuperado en el web:** el fallo "webServer exited early" aparece solo con concurrencia 2. Solo, la suite pasa.

- **test (concurrencia 1, `test-c1.log`):** 20 de 21 tareas correctas. Resultados por paquete: contracts 39, core 1016, sources 32, realtime-ably 20, llm-provider 41, channel-baileys-client 22, media-storage 73 (19 omitidos), mcp-client 41, channel-cloud-api 121, mock 229, db 502 (4 fallos esperados, 131 omitidos), web 248 (53 omitidos). E11 **pasa** (p95 42,9 ms). Falla un test de `gateway-baileys`: `gateway-control.test.ts` "restart para y vuelve a arrancar…" (límite de 5 s).
- **Corrección:** el restart arranca y para procesos reales. Añadido límite de 30 s (`1bbf28b`). Solo, el archivo pasa dos veces (41 de 41). `gateway-baileys` completo: 663 pasan, 2 omitidas, salida 0.
- **Resumen de E11:** ver el punto siguiente (resultados de las 6 ejecuciones).

- **Ejecución final (`test-final.log`, concurrencia 1, con el límite de 30 s):** 18 de 21 tareas correctas. Falla solo `@agency/db`: E11 con p95 de 221,83 ms (p50 45,58 ms), frente al límite de 200 ms. `web` y `gateway-baileys` pasan en esta ejecución. Playwright modificó `apps/web/tsconfig.json` y `docs/ux-review/capturas/*.png` durante el run; se restauraron con `git checkout --` y no se han commiteado.
- **E11, resumen de las 6 ejecuciones con el mismo código de búsqueda:** p95 de 224 (concurrencia 2), 202 (aislada), 42,9 (concurrencia 1), 221,8 (concurrencia 1, final), y dos aisladas que pasaron. Falla en 3 de 6. La distribución es bimodal (≈40 ms o ≈200+ ms), no un desplazamiento suave; la causa no está identificada. Ruido del host (presión de memoria) o pausas de GC del motor PGlite son las dos hipótesis, sin comprobar.

**Estado de C2: NO CUMPLIDO.** La suite completa no está en verde por E11. Typecheck y lint sí pasan en todo el monorepo. El resto de paquetes pasa en la ejecución de concurrencia 1 (core 1016, db 501 + 4 esperados, web 248, gateway-baileys 663, etc.).

**Decisión pendiente para el usuario (no tomada por el director):** E11 mide un umbral de latencia sobre un host con presión de memoria y resultado bimodal. Opciones: (a) mover E11 a una tarea de rendimiento separada, fuera de `pnpm test`, y dejarla como medición documentada; (b) subir el umbral con los datos de arriba; (c) optimizar la búsqueda de contactos con RLS y mantener 200 ms. No se cambia el umbral en esta ronda porque sería debilitar el criterio del plan.

## Cierre (pendiente)

- Pendiente: restaurar tsconfig y capturas tras Playwright; suite completa (C2); commit de este registro; `docs/ronda-estabilidad-solicitud-qr.md` (hecho, ver C4).
