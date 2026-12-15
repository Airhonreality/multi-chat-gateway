# Diseño: sincronización e historial de WhatsApp (2026-12-15)

Objetivo: que el historial de cada chat esté completo y coherente aunque se caiga la base, se corte la conexión con WhatsApp o se reinicie cualquier proceso. Esta noche lo comprobamos a la fuerza: la base se restauró a las 21:10 y el progreso del historial no lo sabía.

## Problema de fondo

Hay dos sitios que saben cosas distintas y no se hablan:

1. **La base de la app** (PGlite): mensajes, conversaciones, contactos. Es lo que ve el usuario.
2. **La cola del gateway** (`history.sqlite`): qué chat ya se pidió, hasta dónde, y si está "done".

Cuando la base vuelve atrás, la cola sigue diciendo "done" y nadie vuelve a pedir esos mensajes. El estado de progreso es una afirmación sobre la base, pero se guarda aparte y no se comprueba.

## Principios

1. **La base de la app es la única fuente de verdad de los mensajes.** La cola solo es un índice de trabajo: se puede perder y reconstruir.
2. **Idempotencia por clave de WhatsApp.** Cada mensaje tiene una clave estable (`remoteJid`, `fromMe`, `id`). Importar dos veces el mismo mensaje no crea duplicados. Ya se usa en parte; hay que hacerlo obligatorio en todas las rutas de escritura.
3. **Completitud comprobada, no asumida.** Un chat no es "done" por lo que dice la cola, sino porque la base tiene mensajes desde el último (más reciente) hasta el más antiguo que WhatsApp devolvió, sin huecos.
4. **Reconciliación al arrancar y periódica.** Para cada chat, compara la base con la cola. Si la base no tiene lo que la cola dice, el chat vuelve a `pending`.
5. **Fallo ruidoso, nunca silencioso.** Si la base no abre o no pasa comprobación de integridad, la sincronización no arranca y lo dice en la pantalla de Canales.

## Piezas

### A. Copias de seguridad (primero, porque protegen lo demás)
- `history.sqlite`: copia con `sqlite3 .backup` (segura con el proceso vivo), cada hora durante el día, y una diaria con 14 días de retención.
- Base PGlite: copia del directorio **solo con la app parada por el lanzador** (PGlite no admite copia en caliente). Diaria, 14 días. Hasta entonces, copia manual antes de cualquier reinicio.
- Cada copia se comprueba al crearla (integridad y apertura). Una copia que no se abre no cuenta.
- Restaurar es un comando documentado y probado, no un recuerdo.

### B. Comprobación de integridad al arrancar
- `PRAGMA integrity_check` sobre `history.sqlite`.
- Apertura de prueba de PGlite antes de que la web sirva páginas.
- Si falla: no se importa nada, se avisa, y la base dañada se conserva intacta.

### C. Reconciliación cola ↔ base
- Por chat: contar mensajes en la base entre el cursor más reciente y el más antiguo registrado.
- Si hay huecos o la base no tiene el mensaje ancla, el chat vuelve a `pending` con su cursor original.
- Se ejecuta al arrancar el gateway y cada hora. Deja traza en el log con cifras.

### D. Cola de salida (web → WhatsApp) y medios
- Mensajes salientes: se guardan en la base como `pendiente` antes de enviarse; se marcan `enviado` con el id de WhatsApp al confirmarse. Si se cae la conexión, quedan pendientes y se reenvían, sin duplicar (el id de cliente evita repetir).
- Medios: se guarda el blob con su hash. La subida se reintenta con tiempo límite. Un medio solo cuenta como subido cuando el hash coincide.

### E. Conexión
- Ya hay pausa automática ante desconexiones repetidas, reintento con backoff y arranque sin QR. Falta: que cada desconexión quede en el log con su motivo, y que la pantalla de Canales muestre el último motivo.

## Qué ya está hecho y qué falta

| Pieza | Estado |
|---|---|
| Clave estable de mensaje | Parcial |
| Cola con reintentos y backoff | Hecho |
| Subida de medios con tiempo límite | Hecho en código, verificado en vivo (100/100) |
| Copias de seguridad automáticas | No hecho |
| Integridad al arrancar | No hecho |
| Reconciliación cola ↔ base | No hecho (es lo que faltó esta noche) |
| Cola de salida con idempotencia | No hecho |

## Orden de construcción
1. Copias de seguridad y comprobación de integridad (A y B). Protegen mientras construimos.
2. Reconciliación (C). Repara el hueco actual de los mensajes perdidos entre las 21:10 y ahora.
3. Cola de salida (D).

## Sobre el script de unión de conversaciones
No es middleware. Es un **script de migración de datos**: junta conversaciones que ya están partidas en la base (una por número, otra por `@lid`). Se ejecuta una vez, con copia previa, y no se ha ejecutado todavía. Lo que sí actúa en cada mensaje nuevo es el cambio de ingesta, que evita crear la conversación duplicada desde el principio.
