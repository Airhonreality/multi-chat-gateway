#!/usr/bin/env bash
# MultiChat Gateway: lanzador local (pensado para doble clic en el escritorio).
#
#   multichatgateway.sh                    Prepara lo técnico, arranca la app y abre el navegador en /.
#                                          La primera vez, la app muestra en el navegador el formulario de primer uso.
#   multichatgateway.sh --perfil DIR       Lo mismo con un perfil aparte: datos limpios dentro de DIR (ver docs/launcher-perfil-limpio.md).
#   multichatgateway.sh --stop             Detiene la app que arrancó este lanzador y su gateway de WhatsApp (con --perfil, solo ese perfil).
#   multichatgateway.sh --status           Indica si la app está en marcha.
#   multichatgateway.sh --preparar         Solo prepara lo técnico (claves, dependencias, base). Lo usa el instalador (instalar.sh).
#   multichatgateway.sh --dry-run          Muestra rutas y puertos resueltos y si el arranque se permitiría. No cambia nada.
#   --perfil DIR se puede combinar con --stop, --status, --preparar y --dry-run.

set -uo pipefail
umask 077

# Un acceso directo de escritorio no siempre hereda el PATH de la terminal: añadimos las rutas habituales de pnpm.
export PATH="$HOME/.local/bin:$HOME/.local/share/pnpm:/usr/local/bin:$PATH"

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
SERVICIO_GATEWAY="multichatgateway-gateway.service"
# Puertos del stack de uso diario (app, gateway y el Chromium de depuración 9223). Un perfil de prueba no los puede usar.
PUERTOS_VIVOS="8080 50298 9223"
# Puertos por defecto de un perfil (si no los fija perfil.env ni una variable): distintos de los vivos.
PUERTO_APP_PERFIL_DEFECTO=50497
PUERTO_GATEWAY_PERFIL_DEFECTO=8091

# Estado de la ejecución. Lo fija resolver_rutas; con --perfil, todas las rutas cuelgan de ese perfil.
ACCION=""
PERFIL_ARG=""
PERFIL=""
ROOT=""
WEB=""
WEB_ENV=""
DATA_DIR=""
STATE_DIR=""
RUN_DIR=""
GATEWAY_DATA_DIR=""
CAPTURE_DIR=""
CAPTURE_COLD_DIR=""
LOG_FILE=""
PID_FILE=""
LOCK_FILE=""
APP_PORT=""
GW_PORT=""
APP_URL=""
APP_HOME=""
REPO_VIVO=""
PERFIL_APP_PORT=""
PERFIL_GW_PORT=""
MOTIVOS=()
SERVER_PID=""

# ---------------------------------------------------------------- mensajes
# Solo se escriben mensajes propios. Nunca valores de claves, correos ni contraseñas.
registro() {
  [[ "${MCG_DRY:-0}" == 1 ]] && return 0
  mkdir -p "$STATE_DIR" 2>/dev/null
  printf '%s %s\n' "$(date '+%F %T')" "$*" >>"$LOG_FILE" 2>/dev/null || true
}
info() { printf '%s\n' "$*"; registro "$*"; }
aviso() { printf '%s\n' "$*" >&2; registro "AVISO: $*"; }
error() {
  printf 'ERROR: %s\n' "$*" >&2
  registro "ERROR: $*"
  # Sin terminal (doble clic desde el escritorio) el usuario no vería el error: se muestra como aviso de escritorio.
  if [[ ! -t 1 && -z "${MCG_NO_NOTIFY:-}" ]] && command -v notify-send >/dev/null 2>&1; then
    notify-send "MultiChat Gateway" "$*" >/dev/null 2>&1 || true
  fi
}
# Los mensajes de error dicen qué pasó y qué hacer, sin jerga. El detalle técnico queda en el log.

# Perfil rechazado: se avisa por pantalla y se sale SIN escribir en ningún log (si el perfil apunta al stack vivo,
# escribir allí sería tocarlo).
rechazar_configuracion() {
  local motivo
  printf 'ERROR: con esta configuración no se puede arrancar MultiChat Gateway:\n' >&2
  for motivo in "${MOTIVOS[@]}"; do
    printf '  - %s\n' "$motivo" >&2
  done
  if [[ ! -t 1 && -z "${MCG_NO_NOTIFY:-}" ]] && command -v notify-send >/dev/null 2>&1; then
    notify-send "MultiChat Gateway" "La configuración del perfil de prueba no es válida. Revisa la terminal." >/dev/null 2>&1 || true
  fi
  exit 3
}

# ---------------------------------------------------------------- rutas y perfil
ruta_real() { realpath -m -- "$1" 2>/dev/null || printf '%s\n' "$1"; }

# Ruta absoluta y normalizada a partir de lo que escribió el usuario (admite ~ y rutas relativas).
ruta_absoluta() {
  local r="$1"
  case "$r" in
    "~") r="$HOME" ;;
    "~/"*) r="$HOME/${r#"~/"}" ;;
  esac
  case "$r" in
    /*) ;;
    *) r="$PWD/$r" ;;
  esac
  ruta_real "$r"
}

# Sí si las dos rutas absolutas (ya reales) son la misma, o una está dentro de la otra.
solapan() {
  [[ "$1" == "$2" || "$1" == "$2"/* || "$2" == "$1"/* ]]
}

puerto_valido() { [[ "$1" =~ ^[0-9]{1,5}$ ]] && (( 10#$1 >= 1 && 10#$1 <= 65535 )); }

# Repositorio del stack de uso diario: el repositorio principal del que cuelga este lanzador (su carpeta común de git).
# Un git worktree apunta al mismo repositorio principal. Vacío si esta copia del lanzador no está en un repositorio git.
calcular_repo_vivo() {
  local comun
  REPO_VIVO=""
  comun="$(git -C "$SCRIPT_DIR" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)"
  [[ -n "$comun" ]] && REPO_VIVO="$(ruta_real "$(dirname -- "$comun")")"
  return 0
}

# Rutas del stack de uso diario que un perfil no puede tocar: la base, el estado, el runtime, las capturas y los
# datos y el .env.local del repositorio vivo. Se listan ya resueltas.
rutas_vivas() {
  local datos="${XDG_DATA_HOME:-$HOME/.local/share}" estado="${XDG_STATE_HOME:-$HOME/.local/state}" ruta
  for ruta in "$datos/multichatgateway/pglite" "$estado/multichatgateway" "$HOME/.cache/mcg-run" \
    "$HOME/.local/share/multi_chat_gateway/captures" "$HOME/.cache/mcg-backups/captures"; do
    ruta_real "$ruta"
  done
  if [[ -n "$REPO_VIVO" ]]; then
    printf '%s\n' "$REPO_VIVO/apps/gateway-baileys/data" "$REPO_VIVO/apps/web/.env.local"
  fi
}

# perfil.env: solo MCG_APP_PORT y MCG_GATEWAY_PORT. Se lee línea a línea, nunca se ejecuta.
leer_perfil_env() {
  local linea clave
  while IFS= read -r linea || [[ -n "$linea" ]]; do
    linea="${linea%$'\r'}"
    [[ -z "$linea" || "$linea" == \#* ]] && continue
    if [[ "$linea" != *=* ]]; then
      MOTIVOS+=("perfil.env tiene una línea que no es CLAVE=VALOR.")
      continue
    fi
    clave="${linea%%=*}"
    case "$clave" in
      MCG_APP_PORT) PERFIL_APP_PORT="${linea#*=}" ;;
      MCG_GATEWAY_PORT) PERFIL_GW_PORT="${linea#*=}" ;;
      *) MOTIVOS+=("perfil.env solo admite MCG_APP_PORT y MCG_GATEWAY_PORT.") ;;
    esac
  done <"$PERFIL/perfil.env"
}

# Fija todas las rutas y puertos. Sin perfil, son las de siempre (las variables MCG_* de prueba siguen valiendo).
# Con perfil, todo se deriva de la carpeta del perfil; las variables MCG_DATA_DIR, MCG_STATE_DIR... se ignoran.
resolver_rutas() {
  ROOT="${MCG_ROOT:-$(cd -- "$SCRIPT_DIR/../.." && pwd)}"
  WEB="$ROOT/apps/web"
  PERFIL=""
  local bruto="${PERFIL_ARG:-${MCG_PERFIL:-}}"
  if [[ -n "$bruto" ]]; then PERFIL="$(ruta_absoluta "$bruto")"; fi
  if [[ -n "$PERFIL" && -f "$PERFIL/perfil.env" ]]; then leer_perfil_env; fi
  # Con perfil, los puertos por defecto son otros: 50298 y 8080 son los del stack de uso diario (ver PUERTOS_VIVOS).
  local app_defecto=50298 gw_defecto=8080
  if [[ -n "$PERFIL" ]]; then
    app_defecto="$PUERTO_APP_PERFIL_DEFECTO"
    gw_defecto="$PUERTO_GATEWAY_PERFIL_DEFECTO"
  fi
  APP_PORT="${MCG_APP_PORT:-${PERFIL_APP_PORT:-$app_defecto}}"
  GW_PORT="${MCG_GATEWAY_PORT:-${PERFIL_GW_PORT:-$gw_defecto}}"
  APP_URL="http://localhost:${APP_PORT}"
  APP_HOME="$APP_URL/"
  if [[ -n "$PERFIL" ]]; then
    DATA_DIR="$PERFIL/pglite"
    STATE_DIR="$PERFIL/state"
    RUN_DIR="$PERFIL/run"
    GATEWAY_DATA_DIR="$PERFIL/gateway-data"
    CAPTURE_DIR="$PERFIL/captures"
    CAPTURE_COLD_DIR="$PERFIL/captures-cold"
    WEB_ENV="$PERFIL/secretos.env"
  else
    DATA_DIR="${MCG_DATA_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/multichatgateway/pglite}"
    STATE_DIR="${MCG_STATE_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/multichatgateway}"
    RUN_DIR="${MCG_RUN_DIR:-$HOME/.cache/mcg-run}"
    GATEWAY_DATA_DIR="${MCG_GATEWAY_DATA_DIR:-$ROOT/apps/gateway-baileys/data}"
    CAPTURE_DIR="${MCG_CAPTURE_DIR:-$HOME/.local/share/multi_chat_gateway/captures}"
    CAPTURE_COLD_DIR="${MCG_CAPTURE_COLD_DIR:-$HOME/.cache/mcg-backups/captures}"
    WEB_ENV="$WEB/.env.local"
  fi
  LOG_FILE="$STATE_DIR/app.log"
  PID_FILE="$STATE_DIR/app.pid"
  LOCK_FILE="$STATE_DIR/launcher.lock"
  calcular_repo_vivo
}

# Comprueba la configuración resuelta. Sin perfil: solo puertos válidos y distintos. Con perfil: además, que no toque
# el stack vivo (puertos, rutas, árbol de código, .env.local). Deja los motivos en MOTIVOS; no escribe nada.
validar_perfil() {
  local ok_app=0 ok_gw=0 p d v real_d
  local -a vivas=() derivadas=()
  if puerto_valido "$APP_PORT"; then ok_app=1; else MOTIVOS+=("MCG_APP_PORT no es un puerto válido (de 1 a 65535)."); fi
  if puerto_valido "$GW_PORT"; then ok_gw=1; else MOTIVOS+=("MCG_GATEWAY_PORT no es un puerto válido (de 1 a 65535)."); fi
  if (( ok_app && ok_gw )) && (( 10#$APP_PORT == 10#$GW_PORT )); then
    MOTIVOS+=("La app y el gateway no pueden usar el mismo puerto ($APP_PORT).")
  fi
  [[ -z "$PERFIL" ]] && return 0

  case "$PERFIL" in
    / | "$HOME")
      MOTIVOS+=("El perfil no puede ser la raíz del disco ni tu carpeta personal.")
      return 0
      ;;
  esac
  for p in $PUERTOS_VIVOS; do
    if (( ok_app )) && (( 10#$APP_PORT == p )); then MOTIVOS+=("MCG_APP_PORT $APP_PORT es un puerto del stack vivo ($p)."); fi
    if (( ok_gw )) && (( 10#$GW_PORT == p )); then MOTIVOS+=("MCG_GATEWAY_PORT $GW_PORT es un puerto del stack vivo ($p)."); fi
  done

  mapfile -t vivas < <(rutas_vivas)
  derivadas=("$PERFIL" "$DATA_DIR" "$STATE_DIR" "$RUN_DIR" "$GATEWAY_DATA_DIR" "$CAPTURE_DIR" "$CAPTURE_COLD_DIR" "$WEB_ENV")
  for d in "${derivadas[@]}"; do
    real_d="$(ruta_real "$d")"
    for v in "${vivas[@]}"; do
      if solapan "$real_d" "$v"; then
        MOTIVOS+=("La carpeta del perfil ($real_d) se solapa con una ruta del stack vivo ($v).")
        break
      fi
    done
  done

  # El perfil necesita su propio árbol de código: dos "next dev" sobre la misma carpeta se pisan (.next).
  local raiz_real
  raiz_real="$(ruta_real "$ROOT")"
  if [[ -n "$REPO_VIVO" && "$raiz_real" == "$REPO_VIVO" ]]; then
    MOTIVOS+=("El código que usa este lanzador ($ROOT) es el del stack vivo. El perfil necesita un árbol aparte (un git worktree, con MCG_ROOT).")
  elif [[ -f "$ROOT/apps/web/.env.local" ]]; then
    MOTIVOS+=("El árbol de código ($ROOT) tiene apps/web/.env.local: Next cargaría sus claves en el perfil. Usa un árbol sin ese fichero.")
  fi
  return 0
}

# Crea las carpetas del perfil (solo en los modos que escriben). Sin perfil no hace nada.
preparar_carpetas_perfil() {
  [[ -n "$PERFIL" ]] || return 0
  local d
  for d in "$PERFIL" "$STATE_DIR" "$RUN_DIR" "$GATEWAY_DATA_DIR" "$CAPTURE_DIR" "$CAPTURE_COLD_DIR"; do
    mkdir -p "$d" && chmod 700 "$d"
  done
}

# Orden para parar este mismo perfil (o el uso diario), para mostrarla en los mensajes.
orden_parar() {
  if [[ -n "$PERFIL" ]]; then
    printf '%s --perfil %s --stop' "$SCRIPT_DIR/multichatgateway.sh" "$PERFIL"
  else
    printf '%s --stop' "$SCRIPT_DIR/multichatgateway.sh"
  fi
}

# ---------------------------------------------------------------- utilidades
app_responde() { curl -s -o /dev/null --max-time 4 "$APP_URL/acceso"; }

abrir_navegador() {
  if [[ -n "${MCG_NO_BROWSER:-}" ]]; then return 0; fi
  if command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$APP_HOME" >/dev/null 2>&1 &
  else
    info "Abre tu navegador en: $APP_HOME"
  fi
}

# Lee una variable del fichero de configuración (sin imprimirla).
valor_de() {
  [[ -f "$WEB_ENV" ]] || return 0
  grep -E "^$1=" "$WEB_ENV" | tail -n 1 | cut -d= -f2- | tr -d '\r'
}

# Valor nuevo para una clave que falta. Las claves de servicios externos (Inngest, Ably) no se pueden
# generar de verdad: se ponen marcadores locales que el modo dev no usa (REALTIME_MODE=sse).
valor_nuevo() {
  case "$1" in
    ENCRYPTION_MASTER_KEY | AUTH_SECRET) openssl rand -base64 32 ;;
    INNGEST_SIGNING_KEY) printf 'local-%s' "$(openssl rand -hex 32)" ;;
    INNGEST_EVENT_KEY | ABLY_API_KEY | ABLY_PUBLIC_KEY | ABLY_SECRET) printf 'local-%s' "$(openssl rand -hex 16)" ;;
    DATABASE_URL) printf 'pglite://sin-uso-local' ;;
    DATA_MODE) printf 'live' ;;
    CHANNEL_MODE) printf 'real' ;;
    NODE_ENV) printf 'development' ;;
    APP_URL) printf '%s' "$APP_URL" ;;
    DB_DRIVER) printf 'pglite' ;;
    PGLITE_DATA_DIR) printf '%s' "$DATA_DIR" ;;
    REALTIME_MODE) printf 'sse' ;;
  esac
}

# Escribe KEY=VALUE en la configuración (apps/web/.env.local, o secretos.env en modo perfil) sin mostrar el valor.
# Reemplaza la línea si existe y vacía.
escribir_valor() {
  local clave="$1" valor="$2" tmp="$WEB_ENV.tmp.$$"
  if [[ -f "$WEB_ENV" ]] && grep -q "^$clave=" "$WEB_ENV"; then
    awk -v k="$clave" -v v="$valor" 'index($0, k "=") == 1 { print k "=" v; next } { print }' "$WEB_ENV" >"$tmp"
  else
    { [[ -f "$WEB_ENV" ]] && cat "$WEB_ENV"; printf '%s=%s\n' "$clave" "$valor"; } >"$tmp"
  fi
  chmod 600 "$tmp"
  mv -f "$tmp" "$WEB_ENV"
}

pare_si() { [[ "${MCG_STOP_AFTER:-}" == "$1" ]] && { info "Parada de prueba tras '$1'."; exit 0; }; }

# Estado de la instalación (pending | owner_created | completed) leído de la base PGlite.
estado_instalacion() {
  local mk
  mk="$(valor_de ENCRYPTION_MASTER_KEY)"
  (cd "$WEB" && ENCRYPTION_MASTER_KEY="$mk" DB_DRIVER=pglite PGLITE_DATA_DIR="$DATA_DIR" \
    pnpm exec tsx scripts/launcher-bootstrap.ts status 2>>"$LOG_FILE") | tail -n 1
}

# Ejecuta un comando del script TypeScript de instalación. Los datos del propietario llegan por stdin.
bootstrap() {
  local mk
  mk="$(valor_de ENCRYPTION_MASTER_KEY)"
  (cd "$WEB" && ENCRYPTION_MASTER_KEY="$mk" DB_DRIVER=pglite PGLITE_DATA_DIR="$DATA_DIR" \
    pnpm exec tsx scripts/launcher-bootstrap.ts "$1")
}

lista_faltantes() {
  local k
  for k in DATA_MODE CHANNEL_MODE NODE_ENV APP_URL DATABASE_URL DB_DRIVER PGLITE_DATA_DIR REALTIME_MODE \
    ENCRYPTION_MASTER_KEY AUTH_SECRET INNGEST_SIGNING_KEY INNGEST_EVENT_KEY \
    ABLY_API_KEY ABLY_PUBLIC_KEY ABLY_SECRET; do
    [[ -n "$(valor_de "$k")" ]] || printf '%s\n' "$k"
  done
}

# Servidor en marcha según nuestro PID file (el grupo de procesos tiene el mismo id que el PID).
servidor_vivo() {
  [[ -f "$PID_FILE" ]] || return 1
  local pid
  pid="$(cat "$PID_FILE" 2>/dev/null)"
  [[ -n "$pid" ]] && kill -0 -- "-$pid" 2>/dev/null
}

# El servidor recién lanzado puede no tener grupo todavía (setsid aún no se ha ejecutado): se mira el PID y el grupo.
servidor_arrancado_vivo() {
  kill -0 "$SERVER_PID" 2>/dev/null || kill -0 -- "-$SERVER_PID" 2>/dev/null
}

# El gateway de WhatsApp lo arranca la app (botón "Conectar WhatsApp") en su propio grupo de procesos y deja
# su PID en gateway.pid, en la carpeta de runtime (MCG_RUN_DIR, la misma que usa gateway-control.sh). Se para aparte,
# antes que la app. Solo guarda el PID: nunca el código de emparejamiento.
detener_gateway() {
  local gpid
  gpid="$(cat "$RUN_DIR/gateway.pid" 2>/dev/null)"
  [[ -n "$gpid" ]] || return 0
  kill -TERM -- "-$gpid" 2>/dev/null || kill -TERM "$gpid" 2>/dev/null || true
  rm -f "$RUN_DIR/gateway.pid"
}

# $2 = "con_gateway" (por defecto) para la parada explícita; "sin_gateway" al cerrar la app con Ctrl+C o al
# cerrar la ventana: así WhatsApp sigue conectado. Solo --stop para el gateway de verdad.
detener_servidor() {
  local pid="$1"
  if [[ "${2:-con_gateway}" == "con_gateway" ]]; then detener_gateway; fi
  [[ -n "$pid" ]] || return 0
  kill -TERM -- "-$pid" 2>/dev/null || true
  local i
  for ((i = 0; i < 15; i++)); do
    kill -0 -- "-$pid" 2>/dev/null || break
    sleep 1
  done
  kill -KILL -- "-$pid" 2>/dev/null || true
  rm -f "$PID_FILE"
}

al_interrumpir() {
  info ""
  info "Cerrando la app. WhatsApp sigue conectado: el gateway sigue en marcha."
  detener_servidor "$SERVER_PID" "sin_gateway"
  info "App cerrada. Para parar también WhatsApp usa: $(orden_parar)"
  exit 0
}

# ---------------------------------------------------------------- modos sin arranque
# Parada pedida a mano (--stop): queda en app.log quién la pidió y se deja la marca que impide que /canales
# vuelva a arrancar WhatsApp sola. Solo la borra el botón "Conectar WhatsApp" (ver parada-manual.ts).
registrar_y_marcar_parada() {
  local terminal usuario
  usuario="${USER:-$(id -un 2>/dev/null)}"
  if [[ -t 0 ]]; then terminal="$(tty)"; else terminal="sin terminal (lanzado desde el escritorio)"; fi
  registro "Parada pedida con --stop por el usuario $usuario desde $terminal."
  mkdir -p "$STATE_DIR" 2>/dev/null && chmod 700 "$STATE_DIR" 2>/dev/null
  printf '{"fecha":"%s","origen":"launcher --stop","motivo":"parada manual pedida con multichatgateway.sh --stop"}\n' \
    "$(date '+%Y-%m-%dT%H:%M:%S%z')" >"$STATE_DIR/gateway-parada-manual.json" 2>/dev/null || true
}

modo_parar() {
  registrar_y_marcar_parada
  parar_servicio_gateway
  if servidor_vivo; then
    detener_servidor "$(cat "$PID_FILE")"
    info "App parada."
  else
    # La app puede estar cerrada con WhatsApp aún conectado (cerrar la app no para el gateway): --stop también lo para.
    detener_gateway
    rm -f "$PID_FILE"
    info "El lanzador no tiene ninguna app en marcha."
    if app_responde; then
      aviso "Pero hay algo respondiendo en $APP_URL que no arrancó este lanzador. Páralo tú."
    fi
  fi
}

# Si el instalador registró el gateway como servicio de usuario (ver install-gateway-service.sh), --stop también lo para.
# Ese servicio es el gateway de uso diario: un perfil de prueba nunca lo toca.
parar_servicio_gateway() {
  if [[ -n "$PERFIL" ]]; then
    info "Perfil de prueba: el servicio de WhatsApp de uso diario no se toca."
    return 0
  fi
  local base="${MCG_INSTALL_PREFIX:-$HOME}"
  [[ -f "$base/.config/systemd/user/$SERVICIO_GATEWAY" ]] || return 0
  if "${MCG_SYSTEMCTL:-systemctl}" --user stop "$SERVICIO_GATEWAY" >/dev/null 2>&1; then
    info "Gateway de WhatsApp (servicio) parado."
  else
    aviso "No se pudo parar el servicio del gateway de WhatsApp. Revisa: systemctl --user status $SERVICIO_GATEWAY"
  fi
}

modo_estado() {
  if servidor_vivo && app_responde; then
    info "App en marcha: $APP_HOME"
  elif app_responde; then
    info "Hay algo respondiendo en $APP_URL (no lo arrancó este lanzador)."
  else
    info "La app no está en marcha."
  fi
}

# Muestra lo que haría el lanzador con esta configuración. No crea ni cambia nada. Devuelve 3 si el arranque
# real se negaría (perfil que toca el stack vivo, o puertos no válidos).
modo_simulacro() {
  MCG_DRY=1
  info "== Simulacro (no cambia nada) =="
  if [[ -n "$PERFIL" ]]; then
    info "Perfil:                $PERFIL (datos aparte)"
  else
    info "Perfil:                ninguno: se usan los datos de la app de uso diario"
  fi
  info "Raíz del repositorio:  $ROOT"
  info "Puerto y URL:          $APP_PORT  ($APP_URL)"
  info "Puerto del gateway:    $GW_PORT  (PORT del gateway; sin variable, 8080)"
  info "Base local (PGlite):   $DATA_DIR  $( [[ -d "$DATA_DIR" ]] && echo '(existe)' || echo '(no existe, se creará)' )"
  info "Estado (marcas, pid):  $STATE_DIR"
  info "Log:                   $LOG_FILE"
  info "Runtime (lock, pid):   $RUN_DIR"
  info "Carpeta del gateway:   $GATEWAY_DATA_DIR"
  info "Capturas:              $CAPTURE_DIR"
  info "Capturas frías:        $CAPTURE_COLD_DIR"
  if [[ -n "$PERFIL" ]]; then
    info "Servicio de WhatsApp:  no se toca (es del uso diario)"
  fi
  if [[ -f "$WEB_ENV" ]]; then
    local faltan
    faltan="$(lista_faltantes | tr '\n' ' ')"
    info "Configuración:         $WEB_ENV (existe)"
    info "Claves que se generarían: ${faltan:-ninguna}"
  else
    info "Configuración:         $WEB_ENV (no existe, se creará con claves nuevas)"
  fi
  if [[ -d "$ROOT/node_modules" && -d "$WEB/node_modules" ]]; then
    info "Dependencias:          instaladas"
  else
    info "Dependencias:          se instalarían con pnpm install"
  fi
  if app_responde; then
    info "Servidor:              ya responde en $APP_URL (no se arrancaría otro)"
  else
    info "Servidor:              arrancaría en $APP_URL"
  fi
  info "Estado de instalación: se comprobará en la base al arrancar (no se abre aquí)."
  if (( ${#MOTIVOS[@]} > 0 )); then
    local motivo
    for motivo in "${MOTIVOS[@]}"; do
      info "RECHAZADO: $motivo"
    done
    info "Veredicto:             el arranque real se negaría con esta configuración."
    return 3
  fi
  info "Veredicto:             el arranque sería posible con estas rutas."
  return 0
}

# ---------------------------------------------------------------- arranque
comprobar_herramientas() {
  local h
  for h in pnpm node curl openssl flock setsid; do
    if ! command -v "$h" >/dev/null 2>&1; then
      registro "Falta la herramienta: $h"
      if [[ "$h" == pnpm ]]; then
        error "Falta pnpm, el gestor de paquetes que usa la app. Instálalo y vuelve a abrir MultiChat Gateway."
      else
        error "Falta una utilidad básica de este equipo que MultiChat Gateway necesita. Pide ayuda a quien te instaló la app y vuelve a abrirlo."
      fi
      exit 1
    fi
  done
  local mayor
  mayor="$(node -p 'process.versions.node.split(".")[0]')"
  if (( mayor < 22 )); then
    error "Necesitas una versión más nueva de Node.js (la 22 o superior). Tienes la $(node -v). Actualízala y vuelve a abrir MultiChat Gateway."
    exit 1
  fi
}

asegurar_entorno() {
  if [[ ! -f "$WEB_ENV" ]]; then
    : >"$WEB_ENV"
    chmod 600 "$WEB_ENV"
    if [[ -n "$PERFIL" ]]; then
      info "Creo la configuración del perfil (secretos.env, solo dentro de ese perfil)."
    else
      info "Creo la configuración local (apps/web/.env.local)."
    fi
  fi
  local faltan k generadas=0
  faltan="$(lista_faltantes)"
  for k in $faltan; do
    escribir_valor "$k" "$(valor_nuevo "$k")"
    generadas=$((generadas + 1))
  done
  (( generadas > 0 )) && info "Claves de configuración generadas automáticamente: $generadas."
  chmod 600 "$WEB_ENV"
  if [[ -z "$PERFIL" && -f "$ROOT/.env.local" ]]; then chmod 600 "$ROOT/.env.local"; fi
  pare_si env
}

asegurar_dependencias() {
  if [[ -d "$ROOT/node_modules" && -d "$WEB/node_modules" && -d "$ROOT/apps/gateway-baileys/node_modules" ]]; then return 0; fi
  info "Instalando dependencias (pnpm install). Tarda un poco la primera vez..."
  (cd "$ROOT" && pnpm install) 2>&1 | tee -a "$LOG_FILE" >/dev/null \
    || { error "No se pudieron descargar las piezas de la app. Comprueba tu conexión a internet y vuelve a abrir MultiChat Gateway. Si sigue fallando, avisa a quien te instaló la app."; exit 1; }
  pare_si deps
}

aplicar_migraciones() {
  mkdir -p "$DATA_DIR" && chmod 700 "$DATA_DIR"
  (cd "$ROOT" && DB_DRIVER=pglite PGLITE_DATA_DIR="$DATA_DIR" pnpm --filter @agency/db db:migrate) >>"$LOG_FILE" 2>&1 \
    || { error "No se pudo preparar la base de datos local. Cierra otras ventanas de MultiChat Gateway y vuelve a abrirlo. Si sigue fallando, avisa a quien te instaló la app."; exit 1; }
}

# Solo lo técnico: base local migrada. El primer uso (organización y primer usuario) lo hace la app en el
# navegador (/registro). Estado "pending" = todavía sin organización: es un estado correcto aquí.
preparar_instalacion() {
  aplicar_migraciones
  local estado
  estado="$(estado_instalacion)"
  case "$estado" in
    pending)
      info "Primer uso: la primera organización se crea en el navegador."
      ;;
    owner_created)
      # Instalación a medias de versiones anteriores del asistente: se cierra sin pedir datos.
      info "Terminando la instalación pendiente..."
      bootstrap finish >/dev/null || { error "No se pudo terminar la preparación inicial de la app. Vuelve a abrir MultiChat Gateway. Si sigue igual, avisa a quien te instaló la app."; exit 1; }
      estado="completed"
      ;;
  esac
  if [[ "$estado" != "completed" && "$estado" != "pending" ]]; then
    registro "Estado de la base local tras preparar: ${estado:-desconocido}"
    error "La base de datos local no está lista. Vuelve a abrir MultiChat Gateway. Si sigue igual, avisa a quien te instaló la app."
    exit 1
  fi
  pare_si base
}

modo_preparar() {
  comprobar_herramientas
  preparar_carpetas_perfil
  mkdir -p "$STATE_DIR" && chmod 700 "$STATE_DIR"
  registro "---- Preparación (instalador) ----"
  asegurar_entorno
  asegurar_dependencias
  info "Preparando la base local..."
  preparar_instalacion
  info "App preparada. Ábrela desde el menú de aplicaciones."
}

# Claves de la configuración del perfil como líneas KEY=VALOR para `env`. Solo modo perfil: en uso normal Next lee
# apps/web/.env.local por sí solo. Nunca se imprimen.
claves_del_perfil() {
  [[ -n "$PERFIL" && -f "$WEB_ENV" ]] || return 0
  local linea
  while IFS= read -r linea || [[ -n "$linea" ]]; do
    linea="${linea%$'\r'}"
    [[ "$linea" =~ ^[A-Z][A-Z0-9_]*= ]] && printf '%s\n' "$linea"
  done <"$WEB_ENV"
  return 0
}

arrancar_servidor() {
  cd "$WEB" || { error "No se encuentra la carpeta de la app. Si la moviste de sitio, crea otra vez el acceso directo desde su nueva ubicación."; exit 1; }
  local -a secretos=() perfil=() sin=()
  mapfile -t secretos < <(claves_del_perfil)
  if [[ -n "$PERFIL" ]]; then
    # Rutas del perfil para la app y el gateway que lanza. Sin variables heredadas que apunten al stack vivo.
    perfil=(MCG_GATEWAY_PORT="$GW_PORT" MCG_GATEWAY_URL="http://127.0.0.1:$GW_PORT" MCG_GATEWAY_DATA_DIR="$GATEWAY_DATA_DIR"
      MCG_RUN_DIR="$RUN_DIR" MCG_CAPTURE_DIR="$CAPTURE_DIR" MCG_CAPTURE_COLD_DIR="$CAPTURE_COLD_DIR")
    sin=(-u GATEWAY_CONTROL_TOKEN -u GATEWAY_DATA_DIR -u PORT -u GATEWAY_PAIRING_CODE -u MCG_OPERATOR)
  fi
  # setsid: el servidor tiene su propio grupo de procesos, así --stop y Ctrl+C paran todo lo que cuelga de él.
  # 9>&- : el servidor no hereda el lock del lanzador.
  # MCG_REPO_DIR: la app la usa para arrancar el gateway de WhatsApp (y para los comandos avanzados, D-17).
  # MCG_STATE_DIR: la app deja ahí el PID del gateway (gateway.pid) para que --stop lo pare.
  # En modo perfil, las claves de secretos.env van antes que las del lanzador: DB_DRIVER, APP_URL... siempre son las del lanzador.
  setsid env ${sin[@]+"${sin[@]}"} ${perfil[@]+"${perfil[@]}"} ${secretos[@]+"${secretos[@]}"} \
    DB_DRIVER=pglite PGLITE_DATA_DIR="$DATA_DIR" APP_URL="$APP_URL" DATA_MODE=live \
    CHANNEL_MODE=real NODE_ENV=development REALTIME_MODE=sse MCG_REPO_DIR="$ROOT" MCG_STATE_DIR="$STATE_DIR" \
    pnpm exec next dev --port "$APP_PORT" --hostname localhost >>"$LOG_FILE" 2>&1 </dev/null 9>&- &
  SERVER_PID=$!
  printf '%s\n' "$SERVER_PID" >"$PID_FILE"
  registro "Servidor arrancado (grupo $SERVER_PID) en $APP_URL"

  info "Arrancando la app en $APP_URL (la primera compilación tarda un poco)..."
  local i
  for ((i = 0; i < 300; i++)); do
    if ! servidor_arrancado_vivo; then
      if tail -n 60 "$LOG_FILE" 2>/dev/null | grep -q "Another next dev server"; then
        error "Ya hay otra copia de la app abierta (quizá una terminal con la app arrancada a mano). Ciérrala y vuelve a abrir MultiChat Gateway."
      else
        error "La app se detuvo al arrancar. Cierra otras ventanas de MultiChat Gateway y vuelve a abrirlo. Si sigue fallando, avisa a quien te instaló la app."
      fi
      rm -f "$PID_FILE"
      exit 1
    fi
    if app_responde; then
      info "App lista: $APP_HOME"
      return 0
    fi
    sleep 1
  done
  error "La app no arrancó a tiempo. La primera vez puede tardar varios minutos. Vuelve a abrir MultiChat Gateway dentro de un rato. Si sigue igual, avisa a quien te instaló la app."
  detener_servidor "$SERVER_PID"
  exit 1
}

esperar_hasta_parar() {
  info ""
  info "MultiChat Gateway está en marcha en: $APP_HOME"
  info "Deja esta ventana abierta mientras uses la app."
  info "Si cierras la app (Ctrl+C o cerrando esta ventana), WhatsApp sigue conectado en segundo plano."
  info "Puedes cerrar el navegador sin problema."
  info "Para parar también WhatsApp, ejecuta desde cualquier sitio: $(orden_parar)"
  if [[ -n "${MCG_NO_WAIT:-}" ]]; then return 0; fi
  while servidor_arrancado_vivo; do
    sleep 2 & wait $!
  done
  # Si la parada la pidió --stop, detener_servidor ya borró el PID file: no es un fallo.
  if [[ ! -f "$PID_FILE" ]]; then
    info "App parada."
    exit 0
  fi
  rm -f "$PID_FILE"
  aviso "La app se ha parado sola. Vuelve a abrir MultiChat Gateway para arrancarla otra vez."
  exit 1
}

modo_arrancar() {
  comprobar_herramientas
  preparar_carpetas_perfil
  mkdir -p "$STATE_DIR" && chmod 700 "$STATE_DIR"

  # Algo responde en el puerto. Solo es "nuestra" app si el servidor que arrancó este lanzador sigue vivo:
  # si no, es otra aplicación y no debemos abrir el navegador contra ella ni decir que todo va bien.
  if app_responde; then
    if servidor_vivo; then
      info "La app ya está en marcha en $APP_URL. Abro el navegador."
      abrir_navegador
      exit 0
    fi
    error "Hay otra aplicación usando la dirección de MultiChat Gateway (localhost:$APP_PORT). Ciérrala y vuelve a abrir MultiChat Gateway."
    exit 1
  fi

  exec 9>"$LOCK_FILE"
  if ! flock -n 9; then
    info "Otra ventana del lanzador está arrancando la app. Espera a que se abra el navegador."
    exit 0
  fi

  registro "---- Arranque del lanzador ----"
  info "MultiChat Gateway (puerto $APP_PORT)${PERFIL:+ · perfil de prueba: $PERFIL}"
  asegurar_entorno
  asegurar_dependencias
  info "Preparando la base local..."
  preparar_instalacion

  trap al_interrumpir INT TERM HUP
  arrancar_servidor
  abrir_navegador
  esperar_hasta_parar
}

# ---------------------------------------------------------------- entrada
# Códigos de salida: 0 correcto, 1 error, 2 uso, 3 configuración rechazada (perfil que toca el stack vivo).
while (( $# > 0 )); do
  case "$1" in
    --perfil)
      if (( $# < 2 )) || [[ -z "$2" ]]; then
        printf 'ERROR: --perfil necesita la carpeta del perfil (por ejemplo, --perfil ~/.cache/mcg-work/perfil-prueba-limpia).\n' >&2
        exit 2
      fi
      PERFIL_ARG="$2"
      shift 2
      ;;
    --perfil=*)
      PERFIL_ARG="${1#--perfil=}"
      if [[ -z "$PERFIL_ARG" ]]; then
        printf 'ERROR: --perfil necesita la carpeta del perfil.\n' >&2
        exit 2
      fi
      shift
      ;;
    --stop | --status | --dry-run | --preparar | -h | --help)
      if [[ -n "$ACCION" ]]; then
        printf 'ERROR: usa una sola acción (--stop, --status, --dry-run o --preparar).\n' >&2
        exit 2
      fi
      ACCION="$1"
      shift
      ;;
    *)
      printf 'ERROR: Opción no reconocida: %s (usa --stop, --status, --dry-run, --preparar, --perfil DIR o --help)\n' "$1" >&2
      exit 2
      ;;
  esac
done

case "$ACCION" in
  -h | --help) sed -n '2,/^$/p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
esac

resolver_rutas
validar_perfil

if [[ "$ACCION" == "--dry-run" ]]; then
  modo_simulacro
  exit $?
fi
if (( ${#MOTIVOS[@]} > 0 )); then rechazar_configuracion; fi

case "$ACCION" in
  "") modo_arrancar ;;
  --stop) modo_parar ;;
  --status) modo_estado ;;
  --preparar) modo_preparar ;;
esac
