# E13 · Calidad y operación mínimas para una instancia de un solo propietario

- **Estado:** aceptada en código y pruebas locales. Pendiente de ejecución real en GitHub Actions y de gitleaks binario (ver "Lo no verificado").
- **Fecha:** 2026-11-06
- **Decisor:** titular del proyecto (alcance de E13, `e13-alcance.md`).
- **Documentos relacionados:** `05-plan-implementacion.md` (F0, ítems 9 a 12, 15, 17); `06-instalacion-y-secretos.md` (§2.3, §4.3, §4.4, §6); `e12-seguridad.md` (redacción de logs).

## Contexto

La instancia la opera una sola persona. Hacen falta cuatro cosas para poder confiar en el despliegue
sin un equipo de operación: que la CI ejecute las pruebas que tocan Postgres real (y no se salten en
silencio), que cada línea de log de una petición o de un job se pueda seguir de punta a punta, que los
errores lleguen a algún sitio si el titular lo configura, y que una rotación de la clave maestra se
pueda hacer sin perder secretos de nivel 1.

## Decisión

1. **CI con Postgres (`test-pg`).** Job en `.github/workflows/ci.yml` con servicio `postgres:17`. Las
   credenciales de prueba viven solo en el workflow y son inútiles fuera del servicio efímero. Ejecuta
   `pnpm --filter @agency/db test:pg` (con `PG_REQUIRED=1`, sin `DATABASE_URL` la prueba falla) y las
   pruebas Postgres de web (`auth-live-session`, `webhook-live-pg`).
2. **Logs con correlación.** `pino@10.4.0` (fijado en `apps/web`) en `src/lib/log/logger.ts`.
   - `src/proxy.ts` asigna un `correlation_id` a cada petición de página o API: reutiliza `X-Request-Id`
     si tiene forma segura (`^[A-Za-z0-9._:-]{8,128}$`), o genera un UUID. Lo devuelve en la respuesta.
   - `src/lib/log/correlation.ts` guarda el id en `AsyncLocalStorage`; el logger lo añade a cada línea.
   - `src/lib/log/http.ts` (`correlatedRoute`) envuelve manejadores de ruta: registra inicio, fin con
     estado y duración, y fallo. `/api/inngest` lo usa; cada invocación de Inngest lleva además
     `inngest_run_id` (de `ctx.run_id`, best effort), que une los pasos de un mismo job.
   - La redacción de `redact.ts` se aplica en la llamada, en el mensaje y en `formatters.log` de pino.
3. **Errores con Sentry opcional.** `@sentry/nextjs@11.11.0` (SDK oficial de Next, fijado) en
   `src/lib/log/error-reporting.ts`. Sin `SENTRY_DSN` no se carga el SDK, no se envía nada y el arranque
   no falla. El cliente es inyectable (`initErrorReporting(env, loadClient)`) para probar la llamada sin
   red. `beforeSend` aplica la redacción; los logs nunca contienen la DSN. `instrumentation.ts` lo
   activa en el arranque y exporta `onRequestError` (envía solo ruta sin query, y método).
4. **Plantilla de ADR e índice.** `docs/decisions/adr-plantilla.md` y `docs/decisions/README.md`.
5. **gitleaks en pre-commit.** `.githooks/pre-commit` ejecuta `gitleaks git --pre-commit --staged`
   (o `protect` en versiones anteriores a 8.19) con `.gitleaks.toml`. Sin binario, avisa con
   instrucciones y deja pasar el commit: el job `gitleaks` del CI sí lo exige. Activación: `pnpm setup:hooks`
   (`git config core.hooksPath .githooks`). No se ejecuta solo: cambia la configuración de git del clon.
6. **Rotación de la clave maestra.** Núcleo en `packages/db/src/key-rotation.ts`; CLI en
   `scripts/rotate-master-key.ts` (`pnpm secrets:rotate-master`). Pasos:
   - `generate --out <fichero>`: 32 bytes aleatorios, modo 0600, fuera del repositorio, nunca impresos.
   - `run --new-key-file <fichero> [--batch N] [--dry-run]`: re-cifra en lotes transaccionales, con
     `where key_version = origen` (sin pisar escrituras concurrentes), verifica que todas las filas
     descifran con la clave nueva y solo entonces pide confirmación para retirar la anterior.
     Es idempotente y reanudable porque el estado vive en `key_version`.
   - Formato: el de `secrets-crypto.ts` (AES-256-GCM, AAD `<organización>|<nombre>|v<versión>`, huella
     HMAC recalculada con la clave nueva), con la versión como parámetro.
   - Antes de tocar nada: la conexión debe ver todas las filas (superusuario o BYPASSRLS, porque
     `secrets` tiene `FORCE ROW LEVEL SECURITY`) y toda `key_version` presente debe tener clave conocida.

## Alternativas consideradas

| Alternativa | Por qué no se eligió |
|---|---|
| `@sentry/node` directo | Next ya usa su propio runtime; `@sentry/nextjs` es el SDK previsto para Next. Sin ventaja para el caso de uso |
| Sentry sin adaptador inyectable | Las pruebas tendrían que tocar la red o un DSN real |
| Correlación solo con `headers()` de `next/headers` | Es asíncrono en Next 16 y no funciona en el logger síncrono |
| Clave maestra en la base de datos | Mezcla la clave con los datos que protege (doc 06, §4.3) |
| Rotación en un solo `UPDATE` | Sin lotes ni reanudación, un fallo a mitad deja el estado difícil de recuperar |

## Consecuencias

- **Positivas:** una petición o un job se sigue por `correlation_id`; el CI no puede pasar en verde
  sin ejecutar las pruebas de Postgres; la rotación tiene un procedimiento verificable.
- **Negativas:** `@sentry/nextjs` añade dependencias; el hook de pre-commit depende de que cada
  desarrollador lo active; la rotación exige una conexión con BYPASSRLS o superusuario.
- **Límites conocidos:**
  - La correlación llega a las líneas de los manejadores envueltos con `correlatedRoute`. Las rutas
    que no lo usan (por ejemplo, la guarda de sesión de otras rutas) registran la línea del proxy, pero
    no su línea de guarda con el mismo id. Aplicar el envoltorio a esas rutas es trabajo de sus áreas.
  - Un job de Inngest con varios pasos produce varias invocaciones con `correlation_id` distintos,
    unidas por `inngest_run_id`.
  - El formato de `secrets-crypto.ts` lo replica `key-rotation.ts`. Si uno cambia, hay que cambiar el otro
    (la prueba `key-rotation.test.ts` abre con el AAD documentado).
  - Con `FORCE ROW LEVEL SECURITY`, la rotación necesita una conexión privilegiada. Neon no verificado.

## Verificación

Ejecutado en este entorno (2026-11-06):

- `pnpm --filter @agency/db test:pg` contra Postgres 17 local: 6 archivos, 84 pruebas en verde.
- `apps/web`: `quality-log-correlation.spec.ts` (ids por petición y por job, ausencia de secretos en la
  salida, redacción), `quality-error-reporting.spec.ts` (sin DSN nada se envía; con DSN falsa se llama al
  cliente inyectado y la DSN no aparece en logs; fallo de inicialización no tumba el arranque).
- `packages/db/test/key-rotation.test.ts` (PGlite): 13 pruebas, incluidas rotación en lotes, reanudación
  tras interrupción, verificación que detecta una fila alterada, clave anterior que ya no descifra,
  idempotencia y rechazo de versiones desconocidas.
- Humo del CLI contra una base temporal en Postgres 17: `generate` (modo 0600, rechazo si existe o está
  en el repositorio), `run --dry-run`, `run` (5 filas, 3 lotes, verificación correcta, sin claves en la
  salida), segunda ejecución sin cambios, y rechazo cuando la clave del fichero es la activa.
- `.github/workflows/ci.yml` válido con PyYAML y js-yaml.
- Hook de pre-commit en un clon temporal: sin binario deja pasar el commit con aviso; con un binario que
  falla, bloquea el commit.

## Lo no verificado

- Ejecución real del job `test-pg` en GitHub Actions (solo se validó el YAML).
- Detección de secretos con el binario de gitleaks: no está instalado y no hay sudo. El hook y el CI
  quedan sin probar con un secreto real.
- Envío a Sentry: no se usa red. Solo se verificó la llamada al cliente inyectado.
- Rotación contra Neon: sin verificar el rol de conexión.
- Las pruebas live de web con sesión (`auth-live-session`) fallan en este entorno por la validación de
  `ENCRYPTION_MASTER_KEY`, que no es responsabilidad de E13 (ver el informe de la ola de secretos).
