# Pendientes humanos

Acciones que solo puede hacer una persona. Cada entrada dice qué se pide, por qué, cuándo, y qué se desbloquea. El director sigue con lo demás mientras tanto.

Formato:

```
- AAAA-MM-DD HH:MM · Qué se pide · Por qué · Cuándo · Qué se desbloquea · Estado
```

## Abiertos

- 2026-12-20 00:05 · Revisar el límite de uso de la cuenta: un sub-agente se detuvo dos veces en un día por el límite de cinco horas con créditos agotados. El límite se restableció a las 00:00 del 20-12 (hora de Bogotá). · Si vuelve a pasar, los sub-agentes se detienen y el trabajo se reanuda tras el restablecimiento · Si quieres evitar esperas, decide si amplías el plan o los créditos de uso (es una acción de la cuenta) · Abierto, no bloqueante
- 2026-12-19 · Decidir si se cierran las capturas de primera conexión (2026-12-18-primera-conexion y 2026-12-19-primera-conexion, ambas in_progress) · Es decisión del usuario (misión, pendientes no bloqueantes) · Cuando el usuario quiera · Ninguno: la captura sigue creciendo · Abierto, no bloqueante
- 2026-12-19 · Revisar los commits locales de hoy (sin push y sin reescritura de historia) · Revisión del usuario al volver · Cuando vuelva · Ninguno · Abierto, no bloqueante
- 2026-12-19 · Responder desde el teléfono a los mensajes de prueba · Solo el teléfono del usuario puede responder · Cuando el usuario pueda · Medición de latencia E2E (F5) · Abierto, no bloqueante

## Cerrados

- 2026-12-19 · Escanear el QR del gateway · Es la credencial de la vinculación · Ventana de arranque (0–20 min) · Captura de primera conexión nueva y sincronización desde cero · Cerrado 2026-12-19 11:01 (hora local): vinculación confirmada en el primer latido connected=true y me.id en creds.json
- 2026-12-19 10:41 · Escanear el QR de WhatsApp Web en la ventana del navegador controlado · Es la sesión del navegador de lectura · Ventana de arranque · Comparación con WhatsApp Web (F4) · Cerrado: el usuario inició sesión en Chromium; estado.log marca estado=sesion_iniciada a las 15:41:11 UTC, navegador pid 2844226
- 2026-12-20 05:02 · Límite de uso de la cuenta, tercer corte: el límite de 5 horas se agotó de nuevo antes de las 05:00 de Bogotá, con el mensaje de «sin créditos de uso». El sub-agente de la unidad 3a se detuvo y se reanuda con su trabajo parcial. Decidir si se amplía el plan o los créditos. No bloquea el trabajo mientras el límite no vuelva a cortar; si vuelve, la misión se detiene en el último commit verde.
