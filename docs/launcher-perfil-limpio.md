# Perfil de prueba limpio del lanzador

Un **perfil** es una carpeta propia con datos aparte (base, estado, runtime, capturas, carpeta del gateway y
secretos). Arrancar el lanzador con `--perfil DIR` levanta la app y el gateway con esos datos, sin tocar la base
ni el gateway de uso diario. El acceso de escritorio de un perfil es un segundo icono; el principal no cambia.

Implementación: `scripts/launcher/multichatgateway.sh` (lanzador), `scripts/launcher/install-desktop.sh` (iconos),
`apps/web/src/app/canales/gateway-puerto.ts` y `gateway-arranque.ts` (puerto del gateway y lista blanca),
`apps/gateway-baileys/scripts/gateway-control.sh` (`PORT` del gateway).

## Comandos

```bash
scripts/launcher/multichatgateway.sh --perfil ~/.cache/mcg-work/perfil-prueba-limpia            # arranca el perfil
scripts/launcher/multichatgateway.sh --perfil DIR --dry-run   # muestra rutas y puertos, valida, no cambia nada
scripts/launcher/multichatgateway.sh --perfil DIR --stop      # para la app y el gateway de ESE perfil
scripts/launcher/multichatgateway.sh --perfil DIR --status
scripts/launcher/multichatgateway.sh --perfil DIR --preparar  # solo lo técnico (base y claves del perfil)
```

`--perfil DIR` también se puede dar como `MCG_PERFIL=DIR`. Sin perfil, el lanzador se comporta como antes.

## Rutas que salen de la carpeta del perfil

| Ruta | Variable que recibe la app/gateway | Contenido |
|------|-----------------------------------|-----------|
| `DIR/pglite/` | `PGLITE_DATA_DIR` (base del lanzador) | Base PGlite del perfil |
| `DIR/state/` | `MCG_STATE_DIR` | Log `app.log`, `app.pid`, marca de parada, log del gateway |
| `DIR/run/` | `MCG_RUN_DIR` | `gateway.lock` y `gateway.pid` (el control del gateway) |
| `DIR/gateway-data/` | `MCG_GATEWAY_DATA_DIR` (`GATEWAY_DATA_DIR` del gateway) | Sesión de WhatsApp y `control-token` del perfil |
| `DIR/captures/` | `MCG_CAPTURE_DIR` | Capturas de la primera conexión |
| `DIR/captures-cold/` | `MCG_CAPTURE_COLD_DIR` | Copia fría de las capturas |
| `DIR/secretos.env` | (se exporta a la app) | Claves del perfil, permisos 600, generadas en el primer arranque |
| `DIR/perfil.env` | (opcional, lo lee el lanzador) | Solo `MCG_APP_PORT` y `MCG_GATEWAY_PORT` |

`apps/web/.env.local` del código **no se escribe** en modo perfil. Las claves de `secretos.env` se pasan al proceso de
la app; las variables del proceso ganan sobre `.env.local`. Por eso el árbol de código del perfil no puede tener
`apps/web/.env.local` (el lanzador lo rechaza, porque Next cargaría sus claves en el perfil).

Con perfil, `MCG_DATA_DIR`, `MCG_STATE_DIR`, `MCG_RUN_DIR`, `MCG_GATEWAY_DATA_DIR`, `MCG_CAPTURE_DIR` y
`MCG_CAPTURE_COLD_DIR` del entorno se ignoran: las rutas salen de `DIR`. El lanzador quita del entorno de la app
`GATEWAY_CONTROL_TOKEN`, `GATEWAY_DATA_DIR`, `PORT`, `GATEWAY_PAIRING_CODE` y `MCG_OPERATOR` heredados.

## Puertos

| Variable | Defecto sin perfil | Defecto con perfil | Uso |
|----------|--------------------|--------------------|-----|
| `MCG_APP_PORT` | 50298 | 50497 | Puerto de la app (`next dev`) |
| `MCG_GATEWAY_PORT` | 8080 | 8091 | Puerto del gateway. Se pasa como `PORT` al gateway |

Orden de prioridad: variable de entorno, luego `perfil.env`, luego el defecto. Sin variables, el puerto del gateway es
8080 como siempre: la web lo lee de `MCG_GATEWAY_PORT` (o 8080) para lanzarlo y para consultar su QR (`MCG_GATEWAY_URL`
tiene prioridad si se define). Un `MCG_GATEWAY_PORT` no válido **impide** el arranque: nunca cae en silencio a 8080.

## Protección del stack vivo

Con perfil, el lanzador **rechaza** (código de salida 3, sin escribir en ningún log) cualquier configuración que
toque el stack de uso diario:

- Puertos vivos: 8080, 50298 y 9223 (Chromium de depuración), en app o en gateway.
- Carpetas que coinciden o se solapan (dentro o contienen) con las vivas: `~/.local/share/multichatgateway/pglite`,
  `~/.local/state/multichatgateway`, `~/.cache/mcg-run`, `~/.local/share/multi_chat_gateway/captures`,
  `~/.cache/mcg-backups/captures`, `<repo vivo>/apps/gateway-baileys/data` y `<repo vivo>/apps/web/.env.local`.
- El perfil igual a `/` o a tu carpeta personal.
- Un árbol de código (`MCG_ROOT`) que sea el del stack vivo: dos `next dev` sobre la misma carpeta se pisan (`.next`).
  El perfil necesita un git worktree propio con `MCG_ROOT` apuntando a él.
- Un árbol de código con `apps/web/.env.local`.
- Puertos iguales entre sí, puertos no válidos, o claves no admitidas en `perfil.env`.

El "repo vivo" es el repositorio principal del que cuelga el lanzador (su carpeta común de git). Un worktree apunta
al mismo repositorio principal, así que la protección no depende de dónde esté el worktree.

Con perfil, `--stop` no toca el servicio systemd `multichatgateway-gateway.service` (es el gateway de uso diario).

## Icono de escritorio

```bash
bash scripts/launcher/install-desktop.sh                                   # principal, igual que antes
bash scripts/launcher/install-desktop.sh --perfil ~/.cache/mcg-work/perfil-prueba-limpia \
     --nombre "MultiChat Gateway (prueba limpia)"                         # segundo icono
bash scripts/launcher/install-desktop.sh --perfil DIR --desinstalar       # quita solo ese icono
bash scripts/launcher/install-desktop.sh --desinstalar                    # quita solo el principal
```

El icono de perfil se llama `multichatgateway-<nombre de la carpeta>.desktop` (en el menú de aplicaciones y en el
escritorio). Antes de crearlo, el instalador ejecuta `--perfil DIR --dry-run`: si el perfil no es válido, no crea
nada. Ojo: el instalador escribe `Path` y `Exec` con el lanzador de **la copia del repo desde la que se ejecuta**.
Un icono de perfil debe instalarse desde un worktree (no desde el repo vivo), o el lanzador lo rechazará.

`instalar.sh --desinstalar` quita solo el servicio y el icono principal, y no toca ningún perfil. Para desinstalar un
perfil: `MCG_PERFIL=DIR bash scripts/launcher/instalar.sh --desinstalar` (o `--perfil DIR`). Quita su icono y, con
`--borrar-datos` y la confirmación `BORRAR`, su base, su sesión y su estado. No toca el servicio, los iconos, la base ni la
sesión de uso diario, ni los de otro perfil. Si las carpetas del perfil se solapan con las de uso diario, se niega y no
borra nada. Lo comprueba la prueba «Desinstalar un perfil» de `scripts/launcher/pruebas-instalador.sh`.

## Cómo se prueba

- Pruebas automáticas (no tocan el stack vivo: usan un `HOME` y un árbol temporales bajo `~/.cache/mcg-work`):
  - `apps/web/src/lib/launcher-perfil.test.ts`: rutas y puertos del perfil, rechazo de lo vivo, `--stop` con el pid de
    `MCG_RUN_DIR`, servicio de uso diario, arranque hasta la base.
  - `apps/web/src/lib/launcher-escritorio.test.ts`: icono principal, icono de perfil, desinstalación y rechazo.
  - `apps/web/src/lib/launcher-script.test.ts`: las pruebas del lanzador de siempre.
  - `apps/web/src/app/canales/gateway-puerto.test.ts`, `gateway-arranque.test.ts`, `qr-vivo.test.ts`: puerto y
    lista blanca (`PORT` desde `MCG_GATEWAY_PORT`, defecto 8080, captura del perfil).
  - `apps/gateway-baileys/test/gateway-control.test.ts`: `PORT` desde `MCG_GATEWAY_PORT` en `run`.

  ```bash
  cd apps/web && ./node_modules/.bin/vitest run --maxWorkers=2 src/lib/launcher-perfil.test.ts src/lib/launcher-escritorio.test.ts
  ```

- Comprobación a mano sin riesgo: `--perfil DIR --dry-run` imprime cada ruta y puerto resueltos y termina con
  `Veredicto`. Código de salida 0 si el arranque sería posible, 3 si se rechazaría (con los motivos).

- Arranque real del perfil: solo cuando el árbol de código del perfil es un worktree aparte, sin `.env.local`, y
  con los puertos del perfil libres. La primera vez, el perfil pide su primer uso (organización y usuario) en el
  navegador, y el emparejamiento de WhatsApp lo hace una persona con su teléfono.

## Límites conocidos

- El perfil no copia la base, las sesiones ni las claves del uso diario: es limpio a propósito.
- Los scripts `reiniciar-whatsapp.sh` y `copia-seguridad.sh` no conocen el perfil: usan las rutas de uso diario.
- Las pruebas del lanzador no arrancan `next dev` ni el gateway: comprueban la configuración y el arranque hasta la
  base (`MCG_STOP_AFTER=base`).
