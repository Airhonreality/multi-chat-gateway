# Experimento: reconciliación cola ↔ base (2026-12-15)

Hora de referencia: America/Bogota (UTC-5). Gateway pid 1246018 arrancado a las 07:32:42; `reconcile.ts` modificado a las 07:30:09 (el proceso vivo carga la versión actual).

## 1. Estado del código y del proceso
- `reconcile.ts` no tiene comando propio: se invoca desde `HistoryService.start()` (`service.ts`, líneas 191-195) en modo `apply`, al arrancar y cada hora (`RECONCILE_INTERVAL_MS`).
- Está cargado en el gateway vivo. La pasada de arranque se ejecutó a las 07:32:50 en modo `apply` (no en `report`).
- No hay una pasada `report` ejecutada contra la base viva. Las cifras de abajo son las del resumen de arranque, que evalúa el mismo criterio antes de reabrir.

## 2. Informe (cifras de la pasada de arranque)
- Chats completos comprobados: 815 (802 cumplen el criterio, 13 fallan). Sin cursor, no comprobados: 2.
- Chats que fallan, por motivo: `sin_conversacion` 5 chats (sin mensajes en la base), `ancla_antigua_ausente` 7, `ancla_reciente_ausente` 1, `mensajes_insuficientes` 2 (algunos chats cumplen varios motivos).
- Mensajes que faltan (diferencia entre el recuento de la cola y el de la base, solo chats que fallan): 183.
  - 180 de ellos son de los 5 chats sin conversación en la base.
  - 3 son de 2 chats con conversación (4311…5869: 2; 3018…4136: 1).
- Mensajes reencolados al reabrir: 781 (es el total esperado de esos 13 chats, no solo los que faltan).
- Ningún chat quedó sin respuesta de la base. `scopeSuspect` = false.

## 3. Copia de seguridad
- `copias/2026-12-15/history-antes-reconciliacion-20261215-073742.sqlite` (sqlite3 `.backup`, 24.031.232 bytes). `integrity_check` = ok.

## 4. Reapertura
- No se ejecutó un UPDATE manual. La pasada de arranque ya reabrió los 13 chats que fallan (con su cursor original, sin borrar mensajes). Un UPDATE nuevo solo tocaría filas `complete` que cumplan el criterio, y no quedan.
- Espaciado: no se aplicó el escalonado de 60 s propuesto. La cola usa los `next_attempt_at` que fija `reopenChat`, con espaciado de segundos.

## 5. Verificación
- Chats `complete`: 815 (tras la pasada de arranque, antes de los reintentos) → 822 (07:37). Pendientes de reabrir: 3 (2 pending, 1 importing, 1 running en cola backfill).
- Chats reabiertos: 13. De ellos, 10 ya están completos y 3 siguen en curso.
- Peticiones ON_DEMAND (`history.on_demand_request`): 22 iniciadas, 19 respondidas, 2 con timeout y reintento (`history.retry`, intento 1).
- Búsqueda en el log desde 07:32:42: sin 429, 403, device_removed ni conflict.
- Ningún error de integridad. Sin reinicios ni envíos a WhatsApp.

## Discrepancia pendiente
- El planteamiento dice que la base tiene 7 conversaciones. La verificación en vivo de la base responde que 802 de 815 chats sí tienen conversación. Hay que revisar el recuento de conversaciones de la base antes de dar por buena la cifra de 7. No se abrió la base PGlite (está en uso por la app).
