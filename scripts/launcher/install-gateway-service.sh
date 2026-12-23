#!/usr/bin/env bash
# Registra el gateway de WhatsApp como servicio de usuario (systemd --user). Arranca al iniciar sesión.
#
# Uso:
#   bash scripts/launcher/install-gateway-service.sh               Instala o actualiza el servicio (idempotente).
#   bash scripts/launcher/install-gateway-service.sh --estado      Muestra si está instalado, habilitado y activo.
#   bash scripts/launcher/install-gateway-service.sh --dry-run     Muestra la unidad que escribiría. No cambia nada.
#   bash scripts/launcher/install-gateway-service.sh --desinstalar Para, deshabilita y quita la unidad. Mantiene los datos.
#
# Códigos de salida: 0 correcto, 1 error, 3 systemd de usuario no disponible (el instalador general lo trata como aviso).
#
# Variables de prueba (no hacen falta en uso normal):
#   MCG_INSTALL_PREFIX  carpeta base en lugar de $HOME (la unidad va a $BASE/.config/systemd/user).
#   MCG_SYSTEMCTL       binario a usar en lugar de systemctl (por ejemplo un stub en las pruebas).
#
# Sin lo que el usuario tenga que editar: la unidad apunta a este repositorio, a la carpeta de datos del gateway y
# a la URL de la app (APP_URL, copiada de apps/web/.env.local; no es un secreto). Sin emparejar, el gateway la usa
# para pedir el código de alta (ADR-017). Si mueves el repositorio o cambias la URL, vuelve a ejecutar el instalador.
#
# Pendiente (no implementado, sin verificar): macOS (LaunchAgent) y Android/Termux (Termux:Boot).
set -euo pipefail

SERVICE_NAME="multichatgateway-gateway.service"
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
GW_DIR="$ROOT/apps/gateway-baileys"
RUNNER="$SCRIPT_DIR/gateway-servicio.sh"
# Carpeta de datos del gateway: la de rutas.sh (MCG_GATEWAY_DATA_DIR si está definida; si no, la del repositorio).
# shellcheck source=rutas.sh
source "$SCRIPT_DIR/rutas.sh" || { echo "ERROR: falta rutas.sh junto a install-gateway-service.sh." >&2; exit 1; }
fijar_rutas_datos "$ROOT" ""
BASE="${MCG_INSTALL_PREFIX:-$HOME}"
UNIT_DIR="$BASE/.config/systemd/user"
UNIT="$UNIT_DIR/$SERVICE_NAME"
SYSTEMCTL_BIN="${MCG_SYSTEMCTL:-systemctl}"
WEB_ENV="${MCG_WEB_ENV:-$ROOT/apps/web/.env.local}"

die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

# Valor para una directiva de systemd entre comillas: escapa barras, comillas y el carácter especial %.
esc() {
  local v="$1"
  v="${v//\\/\\\\}"
  v="${v//\"/\\\"}"
  v="${v//%/%%}"
  printf '%s' "$v"
}

comprobar_rutas() {
  local r
  for r in "$ROOT" "$RUNNER" "$DATA_DIR" "$APP_URL_UNIDAD"; do
    case "$r" in
      *$'\n'*) die "La ruta contiene un salto de línea; no se puede registrar el servicio: $r" ;;
    esac
  done
}

# Valor de APP_URL de apps/web/.env.local, sin imprimirlo ni dejarlo en el entorno del instalador.
leer_app_url() {
  [[ -f "$WEB_ENV" ]] || return 0
  grep -E '^APP_URL=' "$WEB_ENV" | tail -n 1 | cut -d= -f2- | tr -d '\r' | sed -e 's/^ *//' -e 's/ *$//' || true
}

# Fija APP_URL_UNIDAD desde apps/web/.env.local. Sin APP_URL no hay unidad válida: falla con un mensaje claro.
preparar_app_url() {
  APP_URL_UNIDAD="$(leer_app_url)"
  if [[ -z "$APP_URL_UNIDAD" ]]; then
    die "Falta APP_URL en $WEB_ENV. Sin ella el gateway no puede pedir el código de alta. Vuelve a ejecutar instalar.sh (o multichatgateway.sh --preparar) para que la escriba."
  fi
}

# Unidad generada. Solo contiene rutas y la URL de la app. Ningún código ni secreto.
# Sin ConditionPathExists: el gateway arranca también sin emparejar y espera el código de alta (ADR-017).
# RestartPreventExitStatus=78: una configuración incompleta (sin APP_URL) no se reintenta en bucle.
generar_unidad() {
  local node_dir path_servicio
  node_dir="$(dirname -- "$(command -v node)")"
  path_servicio="$node_dir:/usr/local/bin:/usr/bin:/bin"
  cat <<EOF
[Unit]
Description=MultiChat Gateway: gateway de WhatsApp (arranca al iniciar sesión)
StartLimitIntervalSec=0

[Service]
Type=simple
Environment="PATH=$(esc "$path_servicio")"
Environment="GATEWAY_DATA_DIR=$(esc "$GATEWAY_DATA_DIR")"
Environment="APP_URL=$(esc "$APP_URL_UNIDAD")"
WorkingDirectory=$(esc "$GW_DIR")
ExecStart=/bin/bash "$(esc "$RUNNER")"
Restart=on-failure
RestartSec=10
RestartPreventExitStatus=78
KillMode=control-group
TimeoutStopSec=20

[Install]
WantedBy=default.target
EOF
}

comprobar_systemd() {
  "$SYSTEMCTL_BIN" --user show-environment >/dev/null 2>&1
}

requisitos() {
  command -v node >/dev/null 2>&1 || die "Falta Node.js (versión 22 o superior)."
  local mayor
  mayor="$(node -p 'process.versions.node.split(".")[0]')"
  (( mayor >= 22 )) || die "Node $(node -v) es demasiado antiguo: se necesita la 22 o superior."
  [[ -x "$GW_DIR/node_modules/.bin/tsx" ]] || die "Faltan las dependencias del gateway. Ejecuta primero el instalador (instalar.sh)."
}

instalar_servicio() {
  requisitos
  preparar_app_url
  comprobar_rutas
  if ! comprobar_systemd; then
    echo "Los servicios de usuario (systemd --user) no están disponibles en este equipo: el gateway no se arrancará solo."
    return 3
  fi
  chmod +x "$RUNNER"
  local contenido cambio=1
  contenido="$(generar_unidad)"
  mkdir -p "$UNIT_DIR"
  if [[ -f "$UNIT" ]] && [[ "$(cat "$UNIT")" == "$contenido" ]]; then
    cambio=0
  else
    local tmp="$UNIT.tmp.$$"
    printf '%s\n' "$contenido" >"$tmp"
    chmod 600 "$tmp"
    mv -f "$tmp" "$UNIT"
  fi

  "$SYSTEMCTL_BIN" --user daemon-reload || die "systemd no recargó la configuración de usuario."
  "$SYSTEMCTL_BIN" --user enable "$SERVICE_NAME" >/dev/null || die "No se pudo habilitar el servicio del gateway."
  if "$SYSTEMCTL_BIN" --user is-active --quiet "$SERVICE_NAME"; then
    if (( cambio == 1 )); then
      "$SYSTEMCTL_BIN" --user restart "$SERVICE_NAME" || die "No se pudo reiniciar el servicio tras actualizarlo."
      echo "Servicio actualizado y reiniciado."
    else
      echo "Servicio ya instalado y en marcha."
    fi
  else
    "$SYSTEMCTL_BIN" --user start "$SERVICE_NAME" || die "No se pudo arrancar el servicio del gateway."
    if [[ -f "$DATA_DIR/gateway.json" ]]; then
      echo "Servicio del gateway arrancado."
    else
      echo "Servicio del gateway arrancado en modo alta: muestra un código en el journal (journalctl --user -u $SERVICE_NAME). Introdúcelo en Canales para aprobarlo."
    fi
  fi
}

desinstalar_servicio() {
  if comprobar_systemd; then
    "$SYSTEMCTL_BIN" --user disable --now "$SERVICE_NAME" >/dev/null 2>&1 || true
  fi
  if [[ -f "$UNIT" ]]; then
    rm -f "$UNIT"
    echo "Servicio del gateway quitado."
  else
    echo "El servicio del gateway no estaba instalado."
  fi
  if comprobar_systemd; then
    "$SYSTEMCTL_BIN" --user daemon-reload >/dev/null 2>&1 || true
    "$SYSTEMCTL_BIN" --user reset-failed "$SERVICE_NAME" >/dev/null 2>&1 || true
  fi
  echo "Los datos del gateway (sesión de WhatsApp) no se han borrado: $DATA_DIR"
}

estado_servicio() {
  if [[ -f "$UNIT" ]]; then echo "Unidad:    instalada ($UNIT)"; else echo "Unidad:    no instalada"; return 0; fi
  if comprobar_systemd; then
    echo "Habilitado: $("$SYSTEMCTL_BIN" --user is-enabled "$SERVICE_NAME" 2>/dev/null || echo no)"
    echo "Activo:     $("$SYSTEMCTL_BIN" --user is-active "$SERVICE_NAME" 2>/dev/null || echo no)"
  else
    echo "systemd de usuario no disponible en este equipo."
  fi
}

case "${1:-}" in
  "") instalar_servicio ;;
  --desinstalar) desinstalar_servicio ;;
  --estado) estado_servicio ;;
  --dry-run)
    preparar_app_url
    comprobar_rutas
    echo "== Simulacro (no cambia nada) =="
    echo "Unidad que se escribiría en: $UNIT"
    echo "----"
    generar_unidad
    echo "----"
    echo "Después: daemon-reload, enable y start (o restart si cambió y estaba activa)."
    ;;
  -h | --help) sed -n '2,12p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' ;;
  *) die "Opción no reconocida: $1 (usa --estado, --dry-run, --desinstalar o --help)" ;;
esac
