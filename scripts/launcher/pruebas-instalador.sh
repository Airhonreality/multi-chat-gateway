#!/usr/bin/env bash
# Pruebas de shell del instalador y del servicio del gateway. No toca el systemd real ni instala dependencias.
#
# Monta un repositorio falso en un directorio temporal, con stubs de pnpm, systemctl y tsx, y ejecuta:
# instalación, segunda instalación (idempotencia), parada desde --stop, desinstalación (con y sin borrar datos),
# reinstalación y el caso sin systemd de usuario. Uso: bash scripts/launcher/pruebas-instalador.sh
set -uo pipefail

SRC="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# Temporales bajo ~/.cache/mcg-work, nunca en /tmp (es RAM).
mkdir -p -- "$HOME/.cache/mcg-work/tmp"
TMP="$(mktemp -d "$HOME/.cache/mcg-work/tmp/pruebas-instalador.XXXXXX")"
trap 'rm -rf -- "$TMP"' EXIT

REPO="$TMP/repo"
PASS=0
FAIL=0
ok() { echo "PASA:  $1"; PASS=$((PASS + 1)); }
ko() { echo "FALLA: $1"; FAIL=$((FAIL + 1)); }
check() { local desc="$1"; shift; if "$@" >/dev/null 2>&1; then ok "$desc"; else ko "$desc"; fi; }

# ---------------------------------------------------------------- repositorio falso
mkdir -p "$REPO/scripts/launcher" "$REPO/apps/web/node_modules" "$REPO/node_modules" \
  "$REPO/apps/gateway-baileys/node_modules/.bin" "$TMP/home" "$TMP/state" "$TMP/prefix/Desktop" "$TMP/bin"
for f in instalar.sh multichatgateway.sh rutas.sh install-desktop.sh install-gateway-service.sh gateway-servicio.sh multichatgateway.desktop; do
  cp -- "$SRC/$f" "$REPO/scripts/launcher/$f"
done

cat >"$REPO/apps/gateway-baileys/node_modules/.bin/tsx" <<'EOF'
#!/usr/bin/env bash
echo "TSX_STUB args=[$*] GATEWAY_DATA_DIR=${GATEWAY_DATA_DIR:-} cwd=$(pwd) APP_URL=${APP_URL:-}"
EOF
chmod +x "$REPO/apps/gateway-baileys/node_modules/.bin/tsx"
mkdir -p "$REPO/apps/gateway-baileys/data" && echo "sesion-falsa" >"$REPO/apps/gateway-baileys/data/sesion.txt"

cat >"$TMP/bin/pnpm" <<EOF
#!/usr/bin/env bash
echo "pnpm \$*" >>"$TMP/calls.log"
case "\$*" in *launcher-bootstrap*status*) echo pending ;; esac
exit 0
EOF

cat >"$TMP/bin/systemctl" <<EOF
#!/usr/bin/env bash
echo "systemctl \$*" >>"$TMP/systemctl.log"
ACTIVO="$TMP/servicio-activo"
case "\$*" in
  "--user show-environment") exit 0 ;;
  "--user daemon-reload" | "--user enable "* | "--user reset-failed "*) exit 0 ;;
  "--user start "* | "--user restart "*) touch "\$ACTIVO"; exit 0 ;;
  "--user stop "* | "--user disable --now "*) rm -f "\$ACTIVO"; exit 0 ;;
  "--user is-active --quiet "*) [[ -f "\$ACTIVO" ]] ;;
  "--user is-active "*) if [[ -f "\$ACTIVO" ]]; then echo active; else echo inactive; exit 3; fi ;;
  "--user is-enabled "*) echo enabled ;;
  *) exit 0 ;;
esac
EOF
chmod +x "$TMP/bin/pnpm" "$TMP/bin/systemctl"

# Aislamiento: ninguna variable del usuario puede redirigir la base o la sesión a datos reales.
DATOS_XDG="$TMP/datos"
ENTORNO=(-u MCG_DATA_DIR -u MCG_PERFIL -u MCG_GATEWAY_DATA_DIR
  HOME="$TMP/home" XDG_STATE_HOME="$TMP/state" XDG_DATA_HOME="$DATOS_XDG" MCG_INSTALL_PREFIX="$TMP/prefix"
  MCG_SYSTEMCTL="$TMP/bin/systemctl" MCG_NO_NOTIFY=1 MCG_NO_BROWSER=1 MCG_NO_WAIT=1
  PATH="$TMP/bin:/usr/bin:/bin:/usr/local/bin")
instalar() { env "${ENTORNO[@]}" bash "$REPO/scripts/launcher/instalar.sh" "$@"; }

UNIT="$TMP/prefix/.config/systemd/user/multichatgateway-gateway.service"
DESK_APPS="$TMP/prefix/.local/share/applications/multichatgateway.desktop"
DESK_ESC="$TMP/prefix/Desktop/multichatgateway.desktop"
ENV_LOCAL="$REPO/apps/web/.env.local"
PGLITE="$DATOS_XDG/multichatgateway/pglite"
GW_DATA="$REPO/apps/gateway-baileys/data"

echo "== Sintaxis =="
for f in "$REPO"/scripts/launcher/*.sh; do
  check "bash -n $(basename "$f")" bash -n "$f"
done

echo "== Simulacro (no cambia nada) =="
salida="$(instalar --dry-run 2>&1)"; rc=$?
check "instalar --dry-run sale con 0" test "$rc" -eq 0
check "instalar --dry-run no crea la unidad" test ! -e "$UNIT"
check "instalar --dry-run no crea .env.local" test ! -e "$ENV_LOCAL"

echo "== Primera instalación =="
salida="$(instalar 2>&1)"; rc=$?
echo "$salida" | sed 's/^/    /'
check "primera instalación sale con 0" test "$rc" -eq 0
check "genera .env.local" test -f "$ENV_LOCAL"
check "crea la base local" test -d "$PGLITE"
check "acceso directo en el menú" test -f "$DESK_APPS"
check "acceso directo en el escritorio" test -f "$DESK_ESC"
check "el acceso directo no abre terminal" grep -q '^Terminal=false$' "$DESK_APPS"
check "unidad de servicio escrita" test -f "$UNIT"
check "unidad sin ConditionPathExists (arranca también sin emparejar, ADR-017)" bash -c "! grep -q '^ConditionPathExists=' '$UNIT'"
check "unidad con APP_URL copiada de apps/web/.env.local" grep -qF "Environment=\"APP_URL=$(grep '^APP_URL=' "$ENV_LOCAL" | cut -d= -f2-)\"" "$UNIT"
check "unidad no reintenta la configuración incompleta (RestartPreventExitStatus=78)" grep -q '^RestartPreventExitStatus=78$' "$UNIT"
check "unidad con GATEWAY_DATA_DIR del gateway" grep -qF "Environment=\"GATEWAY_DATA_DIR=$GW_DATA\"" "$UNIT"
check "unidad arranca el runner del repo" grep -qF "ExecStart=/bin/bash \"$REPO/scripts/launcher/gateway-servicio.sh\"" "$UNIT"
check "unidad en default.target (arranque al iniciar sesión, sin linger)" grep -q '^WantedBy=default.target$' "$UNIT"
check "systemctl: daemon-reload, enable y start" bash -c "grep -q 'daemon-reload' '$TMP/systemctl.log' && grep -q 'enable multichatgateway-gateway.service' '$TMP/systemctl.log' && grep -q 'start multichatgateway-gateway.service' '$TMP/systemctl.log'"

echo "== Secretos fuera de la línea de comandos y de la unidad =="
clave="$(grep '^ENCRYPTION_MASTER_KEY=' "$ENV_LOCAL" | cut -d= -f2-)"
check "la clave generada existe (valor no mostrado)" test -n "$clave"
check "la clave no aparece en la llamada a systemctl" bash -c "! grep -qF '$clave' '$TMP/systemctl.log'"
check "la clave no aparece en la unidad" bash -c "! grep -qF '$clave' '$UNIT'"
check "la unidad no menciona emparejamiento ni secretos" bash -c "! grep -qiE 'pairing|secret|token|PAIRING' '$UNIT'"

echo "== Segunda instalación (idempotencia) =="
hash_antes="$(md5sum "$ENV_LOCAL" "$UNIT" "$DESK_APPS" | md5sum)"
reinicios_antes="$(grep -c ' restart ' "$TMP/systemctl.log" || true)"
salida="$(instalar 2>&1)"; rc=$?
echo "$salida" | sed 's/^/    /'
hash_despues="$(md5sum "$ENV_LOCAL" "$UNIT" "$DESK_APPS" | md5sum)"
check "segunda instalación sale con 0" test "$rc" -eq 0
check "no cambia .env.local, unidad ni acceso directo" test "$hash_antes" = "$hash_despues"
check "no reinicia el servicio si la unidad no cambió" test "$reinicios_antes" = "$(grep -c ' restart ' "$TMP/systemctl.log" || true)"
check "la segunda vez dice que ya está instalado" grep -q "ya instalado y en marcha" <<<"$salida"

echo "== Runner del servicio =="
# Sin emparejar con APP_URL: arranca el gateway en modo alta (él pide y muestra el código) y no sale con 0.
salida="$(env -u APP_URL PATH="$TMP/bin:/usr/bin:/bin" GATEWAY_DATA_DIR="$TMP/sin-emparejar" APP_URL="http://app.de.prueba" bash "$REPO/scripts/launcher/gateway-servicio.sh" 2>&1)"; rc=$?
check "sin emparejar con APP_URL arranca tsx (modo alta)" grep -qF "TSX_STUB args=[src/index.ts] GATEWAY_DATA_DIR=$TMP/sin-emparejar cwd=$REPO/apps/gateway-baileys APP_URL=http://app.de.prueba" <<<"$salida"
check "sin emparejar con APP_URL lo indica en el log" grep -q "arranca en modo alta" <<<"$salida"
check "sin emparejar con APP_URL no sale con 0 de forma silenciosa (sale con el código de tsx)" test "$rc" -eq 0
# Sin emparejar y sin APP_URL: error claro con código 78, sin arrancar el gateway.
salida="$(env -u APP_URL PATH="$TMP/bin:/usr/bin:/bin" GATEWAY_DATA_DIR="$TMP/sin-emparejar" bash "$REPO/scripts/launcher/gateway-servicio.sh" 2>&1)"; rc=$?
check "sin emparejar y sin APP_URL sale con 78 (no con 0)" test "$rc" -eq 78
check "sin emparejar y sin APP_URL dice qué falta" grep -q "sin APP_URL" <<<"$salida"
check "sin emparejar y sin APP_URL no arranca el gateway" bash -c '! grep -q TSX_STUB <<<"$1"' _ "$salida"
mkdir -p "$TMP/con-emparejar" && echo '{}' >"$TMP/con-emparejar/gateway.json"
salida="$(env -u APP_URL PATH="$TMP/bin:/usr/bin:/bin" GATEWAY_DATA_DIR="$TMP/con-emparejar" bash "$REPO/scripts/launcher/gateway-servicio.sh" 2>&1)"; rc=$?
check "con emparejamiento arranca tsx en el gateway" grep -qF "TSX_STUB args=[src/index.ts] GATEWAY_DATA_DIR=$TMP/con-emparejar cwd=$REPO/apps/gateway-baileys" <<<"$salida"
check "el runner sale con el código de tsx" test "$rc" -eq 0
# Instalador sin APP_URL en apps/web/.env.local: falla con mensaje claro (no instala una unidad inútil).
printf 'DATA_MODE=live\n' >"$TMP/env-sin-app-url"
salida="$(env "${ENTORNO[@]}" MCG_WEB_ENV="$TMP/env-sin-app-url" bash "$REPO/scripts/launcher/install-gateway-service.sh" --dry-run 2>&1)"; rc=$?
check "instalador sin APP_URL sale con 1" test "$rc" -eq 1
check "instalador sin APP_URL lo dice" grep -q "Falta APP_URL" <<<"$salida"

echo "== Estado y parada desde --stop =="
check "install-gateway-service --estado informa la unidad" bash -c "env ${ENTORNO[*]} bash '$REPO/scripts/launcher/install-gateway-service.sh' --estado | grep -q 'instalada'"
env "${ENTORNO[@]}" bash "$REPO/scripts/launcher/multichatgateway.sh" --stop >/dev/null 2>&1
check "--stop para el servicio del gateway" grep -q -- '--user stop multichatgateway-gateway.service' "$TMP/systemctl.log"

echo "== Desinstalación (sin borrar datos) =="
salida="$(instalar --desinstalar </dev/null 2>&1)"; rc=$?
echo "$salida" | sed 's/^/    /'
check "desinstalación sale con 0" test "$rc" -eq 0
check "quita la unidad" test ! -e "$UNIT"
check "quita el acceso directo del menú" test ! -e "$DESK_APPS"
check "quita el acceso directo del escritorio" test ! -e "$DESK_ESC"
check "para y deshabilita el servicio" grep -q -- '--user disable --now multichatgateway-gateway.service' "$TMP/systemctl.log"
check "conserva las claves" test -f "$ENV_LOCAL"
check "conserva la base local" test -d "$PGLITE"

echo "== Borrado de datos sin confirmación =="
salida="$(instalar --desinstalar --borrar-datos </dev/null 2>&1)"; rc=$?
check "sin terminal no borra nada" bash -c "test -d '$PGLITE' && test -f '$ENV_LOCAL'"
check "sin terminal lo dice" grep -qi "no se ha borrado ningún dato" <<<"$salida"

echo "== Reinstalación tras desinstalar =="
salida="$(instalar 2>&1)"; rc=$?
check "reinstalar tras desinstalar sale con 0" test "$rc" -eq 0
check "vuelve a crear la unidad" test -f "$UNIT"

echo "== Sin systemd de usuario =="
instalar --desinstalar </dev/null >/dev/null 2>&1
salida="$(env "${ENTORNO[@]}" MCG_SYSTEMCTL="$TMP/no-existe" bash "$REPO/scripts/launcher/instalar.sh" 2>&1)"; rc=$?
echo "$salida" | sed 's/^/    /'
check "sin systemd sale con 0" test "$rc" -eq 0
check "sin systemd lo avisa" grep -q "no tiene systemd de usuario" <<<"$salida"
check "sin systemd no crea la unidad" test ! -e "$UNIT"
instalar --desinstalar </dev/null >/dev/null 2>&1

echo "== Dependencia esencial ausente =="
salida="$(env HOME="$TMP/home" PATH="$TMP/no-pnpm:/usr/bin:/bin" MCG_NO_NOTIFY=1 bash "$REPO/scripts/launcher/instalar.sh" 2>&1)"; rc=$?
check "sin pnpm sale con 1" test "$rc" -eq 1
check "sin pnpm dice qué falta" grep -q "Falta pnpm" <<<"$salida"

echo "== Borrado de datos con confirmación en terminal simulada =="
instalar >/dev/null 2>&1
if command -v script >/dev/null 2>&1; then
  printf 'BORRAR\n' | env "${ENTORNO[@]}" script -qec "bash '$REPO/scripts/launcher/instalar.sh' --desinstalar --borrar-datos" /dev/null >/dev/null 2>&1
  check "con BORRAR en terminal se borra la base" test ! -d "$PGLITE"
  check "con BORRAR en terminal se borra la sesión del gateway" test ! -d "$GW_DATA"
  check "con BORRAR en terminal se conservan las claves" test -f "$ENV_LOCAL"
else
  ko "util-linux 'script' no disponible: no se prueba el borrado confirmado"
fi

echo
echo "Resultado: $PASS pasan, $FAIL fallan."
(( FAIL == 0 ))
