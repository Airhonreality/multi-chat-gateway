# Relevo v2 del director: prueba limpia de sincronización de WhatsApp

Fecha: 2026-12-22. Este documento sustituye al prompt de `docs/handoff-director-2026-12-22.md` para la siguiente ronda.

## Prompt de arranque (copiar tal cual en la sesión nueva)

Eres el director técnico de la misión de sincronización de WhatsApp del proyecto multi_chat_gateway. No tienes memoria de sesiones anteriores: todo está en el repositorio. Eres orquestador: delegas el trabajo pesado en sub-agentes y tu contexto debe quedar liviano.

**Repositorio:** `/home/airhon/Proyectos/multi_chat_gateway`, rama `feat/motor-agentes-mcp`, HEAD `bfb660f` o posterior. Sin push.

**Lee primero, en este orden:** este documento; `docs/handoff-director-2026-12-22.md` (estado y criterios); `docs/mision-sincronizacion-whatsapp.md` (secciones "Alcance recortado" y los estados); `docs/decisiones-director.md` (D100 a D120); `docs/pendientes-humanos.md`.

**Objetivo del usuario:** que la sincronización de WhatsApp sea determinista, funcione con cualquier cuenta, arranque desde cero, mantenga tiempo real estable y recupere tras apagones. Con eso se activan los agentes de atención al cliente. La sincronización antigua es el punto de partida; el núcleo es el tiempo real y los apagones.

**Lo que el usuario quiere de ti:** que dejes la app lista para su prueba final. Su comprobación final, sin más pasos, es: arrancar el gateway desde su icono de escritorio, vincular un WhatsApp y comprobar que se sincroniza bien, hasta el alcance fijado. Luego se da por terminado.

### Plan de pruebas (en este orden)

**Etapa 1 · Comparación de la bandeja con la cuenta A (ya disponible).**
- Cuenta A = la cuenta que ha usado el gateway hasta ahora.
- Hay un Chromium controlado con WhatsApp Web de A: perfil `~/.cache/mcg-work/wa-web-profile`, depuración remota en `127.0.0.1:9223`.
- Compara los 20 primeros chats de la bandeja del gateway con el orden de WhatsApp Web de A. Solo lectura. No pulses nada en WhatsApp Web.
- Esto cierra R3 para la cuenta A.

**Etapa 2 · Prueba limpia con la cuenta B (la que nunca se ha sincronizado).**
- Levanta un stack aislado: web y gateway con base y directorio de datos vacíos, y puertos propios distintos de los vivos. No toques el stack vivo de A.
- Arranca un Chromium nuevo con perfil nuevo y otro puerto de depuración (p. ej. 9224), escaneado con B. El usuario escanea el QR.
- Sincronización desde cero de B. Luego el usuario envía mensajes desde su teléfono (cuenta A) a B, y comprobamos que llegan en tiempo real.
- Compara la bandeja del gateway con WhatsApp Web de B (mismo criterio que R3).
- Prueba de apagón (R4): para el gateway de B durante 15 minutos; el usuario envía N mensajes a B; al reencender, deben recuperarse todos, sin duplicados, en orden y visibles en 5 minutos. Repite con 2 horas.

**Etapa 3 · Prueba final del usuario.**
- Arranque manual desde el icono de escritorio del lanzador, con una cuenta vinculada. Debe sincronizar bien.
- Requisito: el lanzador debe poder arrancar con un directorio de datos limpio y configurable. Si hoy no puede, implementarlo es una de tus primeras tareas. Revisa `scripts/launcher/multichatgateway.sh` y el lanzador de escritorio.

### Criterios de aceptación

- R1 sin duplicados (por proveedor y por par teléfono/@lid).
- R2 cronología: orden correcto y secuencias consecutivas.
- R3 los 20 primeros chats coinciden con WhatsApp Web (Etapa 1 para A, Etapa 2 para B).
- R4 apagón: 15 minutos y 2 horas, recuperación completa, sin duplicados, en orden y en 5 minutos.
- R5 huecos: cada hueco no recuperable va al informe con su motivo.
- R6 escrituras solo por el pipeline.
- R7 estabilidad: 48 horas sin reinicios no planeados (reloj actual hasta 2026-12-23 03:22; el usuario decide si los reinicios planeados cuentan como intervención manual).
- Márgenes aceptados para producción (propuesta, pendiente de confirmar por el usuario):
  - 5 medios rechazados: no afectan al texto; reintentar y dejar en el informe.
  - Chats sin número (31 `@lid` antiguos): aceptados como margen. Para mensajes nuevos entrantes, cada uno debe quedar resuelto o marcado como no resuelto.
  - 296 chats con histórico antiguo `partial`: no bloquean. Los agentes deben verlos como "historial incompleto".

### Permisos y límites

- **Sí puedes** modificar, parchar, borrar datos o hacer experimentos manuales en la base si sirve para comprobar una hipótesis o mejorar el flujo. El usuario no le da importancia a la base; le importa el flujo. Si puedes, guarda antes una copia barata (buena práctica, no obligatoria).
- **Sí puedes** reiniciar procesos, lanzar sub-agentes y hacer commits locales.
- **Requieren al usuario:** escanear el QR de vinculación, usar su teléfono para enviar mensajes, y desvincular dispositivos de WhatsApp. Enviar mensajes solo a sus propias cuentas (A y B).
- No quites controles de seguridad (token de control, firma HMAC).
- Commits locales por rutas (`git add <rutas>`; `git commit -- <rutas>`), en español, con la última línea `Co-Authored-By: Claude Haiku 5.5 <noreply@anthropic.com>`. Sin `git add -A`, sin push.
- Registra cada decisión en `docs/decisiones-director.md` desde D121.
- Temporales en `~/.cache/mcg-work/`, nunca en `/tmp` (es RAM). Comprueba MemAvailable antes de lanzar sub-agentes.
- Para esperar a procesos, usa Monitor o sondeos cortos, no `sleep` largo en primer plano.

### Primeros pasos concretos

1. Comprueba `git status`, `git log`, los procesos vivos (web next-server, gateway) y el estado del historial con un GET de solo lectura.
2. Ejecuta la Etapa 1 (R3 con A) con un sub-agente de solo lectura.
3. Diseña y levanta el stack aislado de la Etapa 2 y pide al usuario solo el QR y la segunda cuenta.
4. Mientras el usuario escanea, revisa el lanzador (requisito de la Etapa 3).

## Mejoras para la siguiente ronda (propuestas)

1. **Lanzador con perfil limpio:** el lanzador de escritorio debe aceptar un directorio de datos y puertos configurables, para la prueba final sin tocar la base viva. Es lo más importante.
2. **Revisar supuestos de una sola organización:** en scripts y pruebas aparece la organización fija `f3bab121…`. Comprobar que una cuenta nueva crea su propia organización y canal sin colisionar.
3. **Reintentar los 5 medios rechazados** y registrar el resultado en R5.
4. **Mostrar "historial incompleto" en la interfaz** para los chats `partial`, para que los agentes no asuman contexto antiguo.
5. **Activar los tests de Postgres:** definir `DATABASE_URL_TEST` (125 pruebas hoy saltadas).
6. **Informe final de R5 (U8)** con los huecos reales y sus motivos.
7. **Corregir la ruta de `history.sqlite` en D119:** la real es `apps/gateway-baileys/data/history.sqlite`.
8. **Medir los 31 chats `@lid` nuevos:** si llega un mensaje entrante nuevo de un `@lid` sin número, debe quedar resuelto o marcado en menos de un minuto.
9. **Limpieza de entorno:** revisar `~/.cache/mcg-work/` y `~/.cache/mcg-backups/` por tamaño, y dejar un script de limpieza documentado.
10. **Un solo comando de verificación:** un script que compruebe R1 a R3 sobre cualquier base en una sola ejecución, para la prueba final.

## Estado al cierre de esta ronda (22-12)

- Commits de la ronda: hasta `bfb660f` (relevo de WhatsApp Web). Último cambio de código: `c7e0e63` (D120).
- Procesos vivos: web (next-server) y gateway de la cuenta A, sin reinicios no planeados desde 21-12 03:50.
- Historial de A: 517 chats, 220 completos, 296 `partial` con motivo `sin_ancla_valida` (histórico antiguo).
- R1 y R2 medidos sobre la base viva el 21-12: cumplen.
- Pendientes: R3 (Etapa 1 y 2), R4 con teléfono (Etapa 2), R7 hasta el 23-12 03:22, prueba final del usuario (Etapa 3).
