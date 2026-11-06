# Pruebas de carga con k6

**Alcance:** ráfagas de entradas simuladas y envíos concurrentes del operador (`docs/05-plan-implementacion.md`, F6, punto 1). Los scripts están en `scripts/load/`.

**Advertencias**

- Los números que salgan son del **modo mock** (repositorios en memoria, un proceso Next de desarrollo). No son capacidad de producción.
- Los scripts se niegan a ejecutarse contra hosts que no sean locales. Para un destino remoto hace falta `LOAD_ALLOW_REMOTE=1`, y solo contra una instancia de pruebas con autorización escrita del titular.
- No ejecutar contra producción ni contra Vercel sin autorización.

## Requisitos

- **k6 no está instalado en este entorno.** No se instaló (no hay sudo). Instalar con el método vigente de k6 (verificar en la documentación oficial vigente de k6).
- Servidor mock en marcha:

  ```bash
  export PATH=/home/airhon/.local/bin:$PATH
  DATA_MODE=mock CHANNEL_MODE=simulated APP_URL=http://localhost:3000 \
    pnpm --filter web exec next dev --port 3000
  ```

- Un UUID de conversación del mock. Por defecto se usa la de Lucía Martínez de los fixtures (`e0000000-0000-4000-8000-000000000001`).

## Ejecución

```bash
k6 run -e BASE_URL=http://localhost:3000 \
  -e CONVERSATION_ID=e0000000-0000-4000-8000-000000000001 \
  scripts/load/envios-concurrentes.js

k6 run -e BASE_URL=http://localhost:3000 \
  -e CONVERSATION_ID=e0000000-0000-4000-8000-000000000001 \
  -e RATE=20 -e DURATION=30s -e REPLAY_RATIO=0.2 \
  scripts/load/rafaga-entrante.js
```

| Script | Ruta | Umbrales |
|---|---|---|
| `envios-concurrentes.js` | `POST /api/inbox/conversations/:id/messages` | fallos < 1 %; p95 < 800 ms |
| `rafaga-entrante.js` | `POST /api/realtime/simulate-inbound` (solo mock fuera de producción) | fallos < 1 %; p95 < 1 s (criterio E6) |

`rafaga-entrante.js` mezcla entregas nuevas con reenvíos del mismo `providerEventId`. Un reenvío debe devolver `200` sin crear otro mensaje; la comprobación de "un solo mensaje" está en `apps/web/tests/e2e/realtime.spec.ts`, no en k6.

## Validación de sintaxis sin k6

Sin k6 no se pueden ejecutar los scripts, pero sí comprobar su sintaxis copiándolos a un directorio temporal como `.mjs` y pasando `node --check`. Ver el registro en `docs/decisions/e12-endurecimiento.md`.

## Pendiente

- **Ráfagas de webhooks reales (`cloud-api`):** la ruta HTTP del webhook no existe en `apps/web` (E7). No hay script.
- **Sincronizaciones grandes:** `source-sync` es un stub (E10). No hay script.
- **Carga contra Neon y Vercel:** requiere cuentas del titular y una instancia de pruebas.
