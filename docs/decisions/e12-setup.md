# E12: asistente /setup, comando `pnpm setup:instance` y CI con E2E y gitleaks

Fecha: 2026-11-06. Estado: **parcial**. El asistente comprueba y guía, pero no completa la instalación: falta el estado de instalación, la creación del propietario y la conexión a Neon. Ninguna prueba ha usado cuentas ni servicios externos.

## 1. Qué hace

| Pieza | Dónde | Qué hace |
|---|---|---|
| `pnpm setup:instance` | `scripts/setup-instance.ts` | Verifica node (>= 22) y pnpm (serie 9). Genera las claves de nivel 0 que falten con `scripts/setup-keys.ts`. Pide `DATABASE_URL` y `APP_URL` si no están. Valida el nivel 0 con las reglas de live. Muestra los pasos del titular. |
| `pnpm setup:instance --dir <ruta>` | igual | Trabaja en otro directorio, p. ej. fuera del repositorio. Por defecto, el directorio actual. |
| `pnpm setup:instance --check` | igual | Solo valida el `.env.local` existente. No pregunta ni escribe. Código 0 si el nivel 0 es válido, 1 si no. |
| `/setup` (solo lectura) | `apps/web/src/app/setup/` | Muestra la misma comprobación con las variables del proceso y la lista de pasos del titular. No escribe nada. |
| Comprobación compartida | `apps/web/src/app/setup/instance-check.ts` | `checkLevel0` usa `loadEnv` de `packages/core/src/env.ts` como fuente de verdad y añade lo que env.ts no comprueba: clave maestra de 32 bytes, `APP_URL` HTTPS, formato de `DATABASE_URL`. Nunca devuelve valores. |
| Acceso a `/setup` | `apps/web/src/app/setup/access.ts` | Fuera de producción, libre. En producción, sin `SETUP_TOKEN` no existe (404); con él, exige `?token=` igual, en tiempo constante. |

### Reglas del comando

- Las claves nunca se regeneran si ya existen. Si falta alguna, se generan solo esas (`upsertEnvFile` no toca el resto del archivo).
- `.env.local` se escribe con modo 0600. Está en `.gitignore` (`*.local`). `DATABASE_URL` se guarda ahí y no en el repositorio.
- La DATABASE_URL se pide sin eco en terminal. Sin terminal interactiva, las respuestas se leen de stdin, una línea por pregunta (DATABASE_URL y luego APP_URL).
- Ningún valor se imprime: solo nombres, motivos y huellas (últimos 4 caracteres y longitud).
- Los valores fijos de la instalación son `NODE_ENV=production`, `DATA_MODE=live` y `CHANNEL_MODE=real` (como en `.env.production.example`).
- No llama a ningún servicio externo. No conecta a Neon, Inngest, Ably ni Meta.

## 2. Decisiones

- **Reutilizar `setup-keys.ts`.** La generación y la política de escritura de E12 (hallazgo A) no se duplican. El comando importa `generateKeys` y `runSetupKeys`.
- **Validación en un solo sitio.** El comando y la página usan `checkLevel0`. Las reglas de live salen de `loadEnv`. Si env.ts cambia, el asistente cambia con él.
- **`APP_URL` de sustitución.** Si falta o no es una URL, `loadEnv` recibe un valor de relleno para seguir revisando el resto. Así la lista de faltantes es completa en una sola pasada, y `APP_URL` se reporta aparte.
- **Pasos del titular como datos.** `HOLDER_STEPS` mapea cada paso a las variables que comprueba. Los pasos sin variable (cuentas, decisiones) quedan como `manual`. El asistente no los da por hechos.
- **Token de `/setup` en la URL.** En producción, el formulario usa GET y el token viaja en la URL, así que puede quedar en historiales y registros. Mitigación: `SETUP_TOKEN` se retira de Vercel al terminar (checklist, sección 3, paso 8). Una versión con POST o con estado de instalación en base sustituirá esto.
- **Rama de Vercel.** No se escriben variables de Vercel (`docs/06`, sección 3.3). El comando termina indicando qué cargar.

## 3. Lo que no hace (pendiente)

- Estado de instalación (`installation`), creación del propietario y pantalla de datos de la instancia (`docs/06`, sección 3.2, pasos 3 a 7). Dependen del driver de Neon, que no existe todavía.
- Comprobar `DATABASE_URL` conectando a Neon: requiere cuenta y el driver.
- Validar Inngest, Ably, Meta o el proveedor de IA contra sus servicios. Solo se comprueba que las variables existen y tienen formato.
- Las variables `WHATSAPP_*` y `SETUP_TOKEN`, `AI_BUDGET_USD_DAILY` no las valida `env.ts`. El asistente no las exige.

## 4. CI (`.github/workflows/ci.yml`)

| Job | Comando | Cambio en este paso |
|---|---|---|
| `install` | `pnpm install --frozen-lockfile` | Sin cambios |
| `typecheck`, `lint`, `depcruise` | `pnpm typecheck`, `pnpm lint`, `pnpm depcruise` | Sin cambios |
| `test` | `pnpm exec turbo run test --filter='!web'` | Antes: `pnpm test`, que incluye el E2E de web (Playwright) sin navegador instalado. Ahora excluye `web`. |
| `e2e` (nuevo) | `pnpm --filter web exec playwright install --with-deps chromium` y `pnpm --filter web test` | Job propio con Chromium. `--with-deps` instala las librerías del sistema en el runner de Ubuntu. |
| `gitleaks` | `gitleaks/gitleaks-action@v3.0.0` | Sin cambios. Ver sección 5. |

Todos los jobs usan `pnpm` 9.15.9 y `node-version-file: .nvmrc`.

## 5. gitleaks

- **Binario local: no instalado.** `command -v gitleaks` no devuelve nada, y no hay sudo. No se ha instalado ningún binario. La detección no se ha ejecutado en local.
- **Acción de CI:** `gitleaks/gitleaks-action@v3.0.0` existe (comprobado con la API de GitHub). No se ha ejecutado en GitHub. Las organizaciones pueden necesitar la variable `GITLEAKS_LICENSE`; no se ha comprobado.
- **Configuración:** `.gitleaks.toml` sin cambios en este paso. Los nuevos archivos no incluyen literales con forma de secreto: los valores de prueba son cadenas obviamente falsas y las claves se generan en tiempo de ejecución en directorios temporales.

## 6. Verificación

| Comprobación | Resultado |
|---|---|
| Asistente en directorio temporal fuera del repo, variables incompletas (`/tmp`) | Crea `.env.local` 0600, lista exactamente `INNGEST_SIGNING_KEY`, `INNGEST_EVENT_KEY`, `ABLY_API_KEY`, `ABLY_PUBLIC_KEY`, `ABLY_SECRET`, sale con código 1. No imprime la DATABASE_URL ni las claves. |
| `--check` con variables completas de prueba | Código 0, "Nivel 0 válido". |
| Ruta interactiva con terminal (pseudo-TTY) | La DATABASE_URL tecleada no aparece en la salida. Mismo resultado que la ruta con stdin. |
| `apps/web` `typecheck` | Pasa en los archivos nuevos. El fallo restante es `packages/db/src/repositories.ts`, de otro cambio en curso. |
| `apps/web` `lint` | Pasa. |
| `pnpm depcruise` | Sin violaciones (302 módulos). |
| `playwright test setup-instance setup-page` | 15 pruebas: nivel 0, acceso, comando en directorio temporal, `/setup` en mock y en live. |
| Suite E2E completa de web (`pnpm --filter web test`), una ejecución | 170 de 172 pasan. Fallan `capturas.spec.ts` capturas 08 y 09 (`data-status` de la bandeja). Ejecutado solo `capturas`, 14 de 14 pasan: fallo intermitente con 10 servidores en paralelo, no relacionado con este paso (ver sección 7). |
| YAML de `ci.yml` | Válido con js-yaml 4.3.2 (de `node_modules/.pnpm`) y con PyYAML. Siete jobs. |

## 7. No verificado

- **GitHub Actions.** El workflow no se ha ejecutado en GitHub: el cambio es un commit local, sin push. `pnpm install --frozen-lockfile` local falla por un cambio en curso de `packages/db/package.json` (lockfile desalineado), así que el job `install` fallaría con el estado actual del árbol de trabajo.
- **gitleaks.** Ver sección 5.
- **`--with-deps` en el runner.** No se ha probado en Ubuntu de GitHub.
- **Instalación real.** No hay proyecto de Vercel ni base de Neon. Lo que se valida es el comando y las reglas, no un despliegue.
- **`pnpm test` en la raíz** sigue fallando en `@agency/db` por cambios en curso (migraciones y `seed.ts`), no por este paso. Lo mismo para `pnpm typecheck` (`packages/db/src/repositories.ts`) y para el lockfile.
- **Intermitencia del E2E.** Una ejecución completa dejó dos capturas de la bandeja en rojo que pasan aisladas. Conviene repetir la suite antes de dar la puerta por cerrada.
