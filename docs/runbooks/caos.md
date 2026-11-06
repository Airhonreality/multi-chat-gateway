# Pruebas de caos · escenarios de F6 reproducibles con el mock

**Propósito:** comprobar que ninguna garantía de `docs/03-mensajeria.md` (sección 8) se rompe cuando falla una dependencia (`docs/05-plan-implementacion.md`, F6, punto 2). Sin cuentas ni red: todo se reproduce con el modo `DATA_MODE=mock` y sus escenarios (`docs/decisions/e2-escenarios-mock.md`).

**Regla:** ningún escenario de caos se ejecuta contra una instancia real. Los escenarios que dependen de un proveedor se marcan como pendientes.

## Arranque del entorno de caos

```bash
export PATH=/home/airhon/.local/bin:$PATH
# Un servidor por escenario, como en playwright.config.ts. Ejemplo para envio-fallido en el puerto 3002:
DATA_MODE=mock CHANNEL_MODE=simulated APP_URL=http://localhost:3002 MOCK_SCENARIO=envio-fallido \
  pnpm --filter web exec next dev --port 3002
```

Los escenarios se fijan al arrancar (`MOCK_SCENARIO`). Para cambiar de escenario, reiniciar el servidor.

## Escenarios

### C1 · Caída de la base simulada durante la recepción de un webhook

- **Dependencia:** base de datos (la sincronía exige persistir antes de confirmar a Meta).
- **Reproducción automatizada:** `pnpm --filter @agency/channel-cloud-api exec vitest run webhook-sync`.
- **Qué se prueba:** la base no responde → `503` y no se confirma el mensaje; el reintento de Meta confirma y persiste exactamente una vez; el mismo webhook dos veces produce un único evento; una caída a mitad de lote no duplica lo ya guardado.
- **Garantía protegida:** "Entrada procesada una vez" (`inbound_events` único).
- **Estado:** automatizado (mock). La caída real de Neon (C5) no se ha reproducido.

### C2 · Corte del canal en el envío (fallo permanente)

- **Escenario:** `envio-fallido` (los dos primeros envíos fallan de forma permanente; el tercero sale).
- **Reproducción:** arrancar con `MOCK_SCENARIO=envio-fallido`, enviar desde la bandeja y reintentar. Por API, `POST /api/inbox/conversations/<id>/messages` y después `POST /api/inbox/messages/<id>/retry`.
- **Resultado esperado:** mensaje `failed`, outbox `dead` tras cada fallo; el mensaje no se duplica; el tercer envío sale y queda `sent`.
- **Prueba:** `pnpm --filter web exec playwright test bandeja` (caso de `envio-fallido`) y `pnpm --filter @agency/mock exec vitest run escenarios`.
- **Garantía protegida:** "Salida sin duplicados por reintento".

### C3 · Corte del canal con resultado desconocido

- **Escenario:** `envio-desconocido` (todo envío devuelve `unknown`).
- **Resultado esperado:** el mensaje queda `unknown`; el servidor rechaza reenviarlo (`MESSAGE_NOT_RETRYABLE`). No hay reenvío automático.
- **Prueba:** `pnpm --filter @agency/mock exec vitest run channel-contract escenarios`.
- **Garantía protegida:** regla de no reenvío ante resultado desconocido (`docs/03-mensajeria.md` §4.4).

### C4 · Error transitorio persistente del canal

- **Inyección:** `setFailRate(1)` sobre el canal simulado (solo en pruebas; no hay escenario de navegador para transitorios).
- **Resultado esperado:** backoff con el reloj controlable; tras 8 intentos, mensaje `failed` y outbox `dead`.
- **Prueba:** `pnpm --filter @agency/mock exec vitest run jobs` y `pnpm --filter @agency/core exec vitest run jobs`.

### C5 · Caída de la base real (failover de Neon)

- **Estado:** **pendiente.** Requiere Neon del titular y la base live (E5/E12). El mock no tiene base que caiga.
- **Procedimiento previsto:** en una rama de pruebas de Neon, cortar la conexión (procedimiento vigente de Neon, verificar) y comprobar que el webhook devuelve `503` y que el reintento no duplica.

### C6 · Latencia o error del proveedor de LLM

- **Escenarios:** `llm-lento` (2 s por llamada; el plazo por llamada es de 5 s y el total de 20 s, `docs/decisions/e9-motor-ia.md` §2) y `llm-error` (cada llamada devuelve `LLM_ERROR`).
- **Reproducción:** arrancar con `MOCK_SCENARIO=llm-error` o `llm-lento` y lanzar el pipeline desde las pruebas.
- **Pruebas:** `pnpm --filter @agency/mock exec vitest run llm-scenarios llm-pipeline` y `pnpm --filter @agency/core exec vitest run ai-pipeline`.
- **Resultado esperado:** `llm-error` no envía nada (error reintentable, sin envío); `llm-lento` dentro del plazo envía, por encima del plazo se corta y no se despacha nada.
- **Garantía protegida:** "IA no responde tras intervención humana" y ausencia de envíos sin validar.

### C7 · Reinicio del servicio de jobs (Inngest)

- **Estado:** **parcial.** En mock los jobs corren en `InProcessJobPort`; no hay servidor de Inngest. El CLI de `inngest dev` no se ha ejecutado en este entorno (`docs/decisions/e6-jobs-realtime.md` §1).
- **Proxy automatizado:** un evento entregado dos veces no duplica el mensaje: `pnpm --filter @agency/mock exec vitest run idempotency jobs`.
- **Pendiente:** reinicio real del servidor de desarrollo de Inngest y de la integración en Vercel (verificar en la documentación vigente de Inngest).

### C8 · Caída del gateway Baileys

- **Estado:** no aplicable. El adaptador `baileys-gateway` es opcional y no está implementado (E8, `docs/07-plan-maestro.md`).

### C9 · Caída de Ably

- **Estado:** no aplicable hoy. Realtime es SSE propio y Ably no está decidido (`docs/decisions/e6-jobs-realtime.md` §9, punto c). Se reevalúa al tomar la decisión.
- **Prueba de corte del SSE:** ver `docs/runbooks/corte-realtime.md`.

## Registro de ejecución

Ver `docs/decisions/e12-endurecimiento.md`, sección de verificación. Un escenario sin fecha de ejecución en un ejercicio real figura como no ejecutado.
