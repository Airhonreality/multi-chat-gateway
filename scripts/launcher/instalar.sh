#!/usr/bin/env bash
# Instalador único de MultiChat Gateway. Se puede ejecutar con doble clic (si el escritorio lo permite) o con bash.
#
#   bash scripts/launcher/instalar.sh                       Instala o actualiza. Es seguro repetirlo.
#   bash scripts/launcher/instalar.sh --desinstalar         Quita el servicio del gateway y los accesos directos.
#                                                           Mantiene los datos (base, sesión de WhatsApp, claves).
#   bash scripts/launcher/instalar.sh --desinstalar --borrar-datos
#                                                           Además borra la base local y la sesión de WhatsApp,
#                                                           pero solo si escribes BORRAR en una terminal.
#   bash scripts/launcher/instalar.sh --dry-run             Muestra lo que haría. No cambia nada.
#   --perfil DIR (o MCG_PERFIL) con --desinstalar           Desinstala solo ese perfil de prueba: quita su acceso directo
#                                                           y, con --borrar-datos, sus datos. No toca el servicio, los
#                                                           accesos ni los datos de uso diario ni los de otro perfil.
#                                                           Instalar no admite perfil: para uno usa multichatgateway.sh --perfil DIR.
#
# Qué hace la instalación:
#   1. Comprueba lo esencial (Node 22 o superior, pnpm, curl, openssl, flock, setsid). Si falta, lo dice con un mensaje.
#   2. Prepara la app (claves generadas, dependencias y base local) con multichatgateway.sh --preparar.
#   3. Crea el acceso directo del menú de aplicaciones y del escritorio (install-desktop.sh).
#   4. Registra el gateway de WhatsApp como servicio de usuario que arranca al iniciar sesión
#      (install-gateway-service.sh). Sin systemd de usuario, avisa y lo deja como pendiente.
#
# Sin variables que editar. Variables de prueba: MCG_INSTALL_PREFIX, MCG_SYSTEMCTL, MCG_NO_NOTIFY (ver cada script).
# Las rutas de datos son las de rutas.sh, la misma fuente que usa el lanzador.
# Pendiente (no implementado): macOS (LaunchAgent) y Android/Termux (Termux:Boot). Ver docs/06-instalacion-y-secretos.md.
set -uo pipefail
umask 077

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
LAUNCHER="$SCRIPT_DIR/multichatgateway.sh"
INSTALL_DESKTOP="$SCRIPT_DIR/install-desktop.sh"
INSTALL_SERVICE="$SCRIPT_DIR/install-gateway-service.sh"
# shellcheck source=rutas.sh
source "$SCRIPT_DIR/rutas.sh" || { echo "ERROR: falta rutas.sh junto a instalar.sh. No se instala ni se borra nada." >&2; exit 1; }
export PATH="$HOME/.local/bin:$HOME/.local/share/pnpm:/usr/local/bin:$PATH"

MODO="instalar"
BORRAR_DATOS=0
DRY=0
PERFIL_ARG="${MCG_PERFIL:-}"
while (( $# > 0 )); do
  case "$1" in
    --desinstalar) MODO="desinstalar"; shift ;;
    --borrar-datos) BORRAR_DATOS=1; shift ;;
    --dry-run) DRY=1; shift ;;
    --perfil)
      (( $# >= 2 )) && [[ -n "$2" ]] || { echo "--perfil necesita la carpeta del perfil." >&2; exit 2; }
      PERFIL_ARG="$2"
      shift 2
      ;;
    --perfil=*)
      PERFIL_ARG="${1#--perfil=}"
      [[ -n "$PERFIL_ARG" ]] || { echo "--perfil necesita la carpeta del perfil." >&2; exit 2; }
      shift
      ;;
    -h | --help) sed -n '2,/^set -uo/p' "${BASH_SOURCE[0]}" | sed '$d; s/^# \{0,1\}//'; exit 0 ;;
    *) printf 'Opción no reconocida: %s (usa --desinstalar, --borrar-datos, --dry-run, --perfil DIR o --help)\n' "$1" >&2; exit 2 ;;
  esac
done
if (( BORRAR_DATOS == 1 )) && [[ "$MODO" != "desinstalar" ]]; then
  echo "--borrar-datos solo se usa con --desinstalar." >&2
  exit 2
fi
PERFIL=""
if [[ -n "$PERFIL_ARG" ]]; then PERFIL="$(ruta_absoluta "$PERFIL_ARG")"; fi
fijar_rutas_datos "$ROOT" "$PERFIL"

# Mensajes: van a la salida y, si no hay terminal (doble clic), también a un aviso de escritorio.
avisa() {
  printf '%s\n' "$*"
  if [[ ! -t 1 && -z "${MCG_NO_NOTIFY:-}" ]] && command -v notify-send >/dev/null 2>&1; then
    notify-send "MultiChat Gateway" "$*" >/dev/null 2>&1 || true
  fi
}
falla() {
  printf 'ERROR: %s\n' "$*" >&2
  if [[ ! -t 1 && -z "${MCG_NO_NOTIFY:-}" ]] && command -v notify-send >/dev/null 2>&1; then
    notify-send "MultiChat Gateway: instalación" "$*" >/dev/null 2>&1 || true
  fi
  exit 1
}

# Requisitos esenciales. Node y pnpm no se instalan solos: el mensaje dice exactamente qué falta.
comprobar_esenciales() {
  command -v node >/dev/null 2>&1 || falla "Falta Node.js (versión 22 o superior). Instálalo y vuelve a abrir el instalador."
  local mayor
  mayor="$(node -p 'process.versions.node.split(".")[0]')"
  (( mayor >= 22 )) || falla "Tienes Node.js $(node -v) y se necesita la 22 o superior. Actualízalo y vuelve a abrir el instalador."
  command -v pnpm >/dev/null 2>&1 || falla "Falta pnpm, el gestor de paquetes de la app. Instálalo (por ejemplo: npm install -g pnpm) y vuelve a abrir el instalador."
  local h
  for h in curl openssl flock setsid; do
    command -v "$h" >/dev/null 2>&1 || falla "Falta la utilidad '$h', necesaria para MultiChat Gateway. Instálala con el gestor de paquetes de tu sistema."
  done
}

# Systemd de usuario disponible (Linux con sesión). Sin él, el gateway no se puede registrar como servicio.
systemd_usuario() {
  local bin="${MCG_SYSTEMCTL:-systemctl}"
  command -v "$bin" >/dev/null 2>&1 && "$bin" --user show-environment >/dev/null 2>&1
}

plataforma_pendiente() {
  case "$(uname -s)" in
    Darwin) avisa "macOS: el arranque automático (LaunchAgent) todavía no está implementado. La app se instala, pero el gateway de WhatsApp no arranca solo." ;;
  esac
  if [[ -n "${TERMUX_VERSION:-}" ]]; then
    avisa "Android (Termux): el arranque automático (Termux:Boot) todavía no está implementado. El gateway no arranca solo."
  fi
}

instalar() {
  if [[ -n "$PERFIL" ]]; then
    echo "Este instalador solo instala la app de uso diario. Para un perfil de prueba usa multichatgateway.sh --perfil DIR (o install-desktop.sh --perfil DIR)." >&2
    exit 2
  fi
  comprobar_esenciales
  plataforma_pendiente

  if (( DRY == 1 )); then
    echo "== Simulacro del instalador (no cambia nada) =="
    "$LAUNCHER" --dry-run
    echo "Después: se prepararía la app ($LAUNCHER --preparar)."
    echo "Después: se crearían los accesos directos (install-desktop.sh)."
    if systemd_usuario; then
      "$INSTALL_SERVICE" --dry-run
    else
      echo "Servicio del gateway: systemd de usuario no disponible; quedaría pendiente."
    fi
    return 0
  fi

  echo "1/3 Preparando la app (claves, dependencias y base local). La primera vez tarda un poco..."
  "$LAUNCHER" --preparar || falla "No se pudo preparar la app. Revisa el log en $STATE_DIR/app.log o avisa a quien te instaló la app."

  echo "2/3 Creando el acceso directo (menú de aplicaciones y escritorio)..."
  bash "$INSTALL_DESKTOP" || falla "No se pudo crear el acceso directo."

  echo "3/3 Registrando el gateway de WhatsApp como servicio de usuario..."
  local rc=0
  if systemd_usuario; then
    bash "$INSTALL_SERVICE" || rc=$?
  else
    rc=3
  fi
  case "$rc" in
    0) ;;
    3) avisa "El gateway no se ha registrado como servicio: este equipo no tiene systemd de usuario. Abre la app desde el acceso directo; el gateway queda pendiente de arranque automático." ;;
    *) falla "No se pudo registrar el servicio del gateway (código $rc). La app ya está preparada: vuelve a ejecutar el instalador." ;;
  esac

  avisa "Instalación lista. Abre 'MultiChat Gateway' desde el menú de aplicaciones o el escritorio."
}

# Sí si la carpeta $1 es $2 o está dentro de ella.
contiene() { [[ "$2" == "$1" || "$2" == "$1"/* ]]; }

# Antes de borrar: ninguna ruta de datos puede ser la raíz del disco, vacía, la carpeta personal, la raíz de este
# repositorio ni una carpeta que las contenga. Una variable mal puesta no debe convertir el borrado en algo mayor.
comprobar_rutas_borrables() {
  local d real
  for d in "$DATA_DIR" "$GATEWAY_DATA_DIR" "$STATE_DIR"; do
    real="$(ruta_real "$d")"
    if [[ -z "$d" || "$real" == "/" ]] || contiene "$real" "$HOME" || contiene "$real" "$ROOT"; then
      falla "La ruta de datos '$d' no es segura para borrar. No se borra nada."
    fi
  done
}

# Confirmación explícita para borrar datos: solo en una terminal interactiva. Sin terminal, nunca se borra nada.
confirmar_borrado() {
  if [[ ! -t 0 ]]; then
    echo "No se pueden confirmar en esta ventana: no se borra ningún dato."
    return 1
  fi
  if [[ -n "$PERFIL" ]]; then
    echo "Vas a borrar la base local, la sesión de WhatsApp y el estado del perfil $PERFIL."
  else
    echo "Vas a borrar la base local y la sesión de WhatsApp de este equipo."
  fi
  echo "Las claves ($WEB_ENV) NO se borran."
  printf 'Escribe BORRAR para continuar: '
  local respuesta=""
  read -r respuesta || true
  [[ "$respuesta" == "BORRAR" ]]
}

desinstalar() {
  if (( BORRAR_DATOS == 1 )); then comprobar_rutas_borrables; fi
  if [[ -n "$PERFIL" ]]; then
    # Un perfil solo puede desinstalarse si sus carpetas no se solapan con el uso diario. Si se solapan, no se toca nada.
    local motivos
    motivos="$(motivos_perfil_vivo "$ROOT" "$SCRIPT_DIR" "$PERFIL")"
    if [[ -n "$motivos" ]]; then
      printf 'ERROR: el perfil %s tocaría el uso diario. No se desinstala nada:\n' "$PERFIL" >&2
      sed 's/^/  - /' <<<"$motivos" >&2
      exit 3
    fi
  fi

  if (( DRY == 1 )); then
    echo "== Simulacro de desinstalación (no cambia nada) =="
    if [[ -n "$PERFIL" ]]; then
      echo "Perfil: $PERFIL. Se quitaría su acceso directo; el servicio y los accesos de uso diario no se tocan."
    else
      echo "Se quitarían: el servicio del gateway y los accesos directos."
    fi
    if (( BORRAR_DATOS == 1 )); then
      echo "Con --borrar-datos y confirmación: $DATA_DIR, $GATEWAY_DATA_DIR y $STATE_DIR."
    fi
    return 0
  fi

  if [[ -z "$PERFIL" ]]; then
    if systemd_usuario || [[ -f "${MCG_INSTALL_PREFIX:-$HOME}/.config/systemd/user/multichatgateway-gateway.service" ]]; then
      bash "$INSTALL_SERVICE" --desinstalar || falla "No se pudo quitar el servicio del gateway."
    fi
    bash "$INSTALL_DESKTOP" --desinstalar || falla "No se pudieron quitar los accesos directos."
  else
    bash "$INSTALL_DESKTOP" --perfil "$PERFIL" --desinstalar || falla "No se pudo quitar el acceso directo del perfil."
  fi

  if (( BORRAR_DATOS == 1 )); then
    if confirmar_borrado; then
      rm -rf -- "$DATA_DIR" "$GATEWAY_DATA_DIR" "$STATE_DIR"
      echo "Datos borrados."
    else
      echo "No se ha borrado ningún dato."
    fi
  else
    echo "Datos conservados. Para borrarlos: instalar.sh --desinstalar --borrar-datos${PERFIL:+ (con --perfil $PERFIL)}"
  fi
  echo "Desinstalación terminada. Si la app estaba abierta, ciérrala desde su ventana."
}

case "$MODO" in
  instalar) instalar ;;
  desinstalar) desinstalar ;;
esac
