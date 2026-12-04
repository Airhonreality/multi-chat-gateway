#!/usr/bin/env bash
# MultiChat Gateway: lanzador local (pensado para doble clic en el escritorio).
#
#   multichatgateway.sh             Arranca la app y abre el navegador en /acceso.
#                                   La primera vez pide solo correo y contraseña del propietario.
#   multichatgateway.sh --stop      Detiene la app que arrancó este lanzador.
#   multichatgateway.sh --status    Indica si la app está en marcha.
#   multichatgateway.sh --dry-run   Muestra qué haría con el estado actual. No cambia nada.
#
# Variables de prueba (no hacen falta en uso normal): MCG_ROOT, MCG_DATA_DIR, MCG_STATE_DIR,
# MCG_NO_BROWSER=1, MCG_NO_WAIT=1 (no espera a Ctrl+C), MCG_STOP_AFTER=env|deps|owner.

set -uo pipefail
umask 077

# Un acceso directo de escritorio no siempre hereda el PATH de la terminal: añadimos las rutas habituales de pnpm.
export PATH="$HOME/.local/bin:$HOME/.local/share/pnpm:/usr/local/bin:$PATH"

APP_PORT=50298
APP_URL="http://localhost:${APP_PORT}"

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT="${MCG_ROOT:-$(cd -- "$SCRIPT_DIR/../.." && pwd)}"
WEB="$ROOT/apps/web"
WEB_ENV="$WEB/.env.local"
DATA_DIR="${MCG_DATA_DIR:-$ROOT/.pglite-data}"
STATE_DIR="${MCG_STATE_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/multichatgateway}"
LOG_FILE="$STATE_DIR/app.log"
PID_FILE="$STATE_DIR/app.pid"
LOCK_FILE="$STATE_DIR/launcher.lock"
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
error() { printf 'ERROR: %s\n' "$*" >&2; registro "ERROR: $*"; }

# ---------------------------------------------------------------- utilidades
app_responde() { curl -s -o /dev/null --max-time 4 "$APP_URL/acceso"; }

abrir_navegador() {
  if [[ -n "${MCG_NO_BROWSER:-}" ]]; then return 0; fi
  if command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$APP_URL/acceso" >/dev/null 2>&1 &
  else
    info "Abre tu navegador en: $APP_URL/acceso"
  fi
}

# Lee una variable del .env.local de apps/web (sin imprimirla).
valor_de() {
  [[ -f "$WEB_ENV" ]] || return 0
  grep -E "^$1=" "$WEB_ENV" | tail -n 1 | cut -d= -f2- | tr -d '\r'
}

# Valor nuevo para una clave que falta. Las claves de servicios externos (Inngest, Ably) no se pueden
# generar de verdad: se ponen marcadores locales que el modo dev no usa (REALTIME_MODE=sse).
valor_nuevo() {
  case "$1" in
    ENCRYPTION_MASTER_KEY | AUTH_SECRET) openssl rand -base64 32 ;;
    SETUP_TOKEN) openssl rand -hex 32 ;;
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

# Escribe KEY=VALUE en apps/web/.env.local sin mostrar el valor. Reemplaza la línea si existe y vacía.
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
    ENCRYPTION_MASTER_KEY AUTH_SECRET SETUP_TOKEN INNGEST_SIGNING_KEY INNGEST_EVENT_KEY \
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

detener_servidor() {
  local pid="$1"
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
  info "Parando la app..."
  detener_servidor "$SERVER_PID"
  info "App parada."
  exit 0
}

# ---------------------------------------------------------------- modos sin arranque
modo_parar() {
  if servidor_vivo; then
    detener_servidor "$(cat "$PID_FILE")"
    info "App parada."
  else
    rm -f "$PID_FILE"
    info "El lanzador no tiene ninguna app en marcha."
    if app_responde; then
      aviso "Pero hay algo respondiendo en $APP_URL que no arrancó este lanzador. Páralo tú."
    fi
  fi
}

modo_estado() {
  if servidor_vivo && app_responde; then
    info "App en marcha: $APP_URL/acceso"
  elif app_responde; then
    info "Hay algo respondiendo en $APP_URL (no lo arrancó este lanzador)."
  else
    info "La app no está en marcha."
  fi
}

modo_simulacro() {
  MCG_DRY=1
  info "== Simulacro (no cambia nada) =="
  info "Raíz del repositorio:  $ROOT"
  info "Puerto y URL:          $APP_PORT  ($APP_URL)"
  info "Base local (PGlite):   $DATA_DIR  $( [[ -d "$DATA_DIR" ]] && echo '(existe)' || echo '(no existe, se creará)' )"
  info "Log:                   $LOG_FILE"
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
}

# ---------------------------------------------------------------- arranque
comprobar_herramientas() {
  local h
  for h in pnpm node curl openssl flock setsid; do
    command -v "$h" >/dev/null 2>&1 || { error "No encuentro '$h'. Instálalo y vuelve a intentarlo."; exit 1; }
  done
  local mayor
  mayor="$(node -p 'process.versions.node.split(".")[0]')"
  if (( mayor < 22 )); then
    error "Necesitas Node.js 22 o superior (tienes $(node -v))."
    exit 1
  fi
}

asegurar_entorno() {
  if [[ ! -f "$WEB_ENV" ]]; then
    : >"$WEB_ENV"
    chmod 600 "$WEB_ENV"
    info "Creo la configuración local (apps/web/.env.local)."
  fi
  local faltan k generadas=0
  faltan="$(lista_faltantes)"
  for k in $faltan; do
    escribir_valor "$k" "$(valor_nuevo "$k")"
    generadas=$((generadas + 1))
  done
  (( generadas > 0 )) && info "Claves de configuración generadas automáticamente: $generadas."
  chmod 600 "$WEB_ENV"
  [[ -f "$ROOT/.env.local" ]] && chmod 600 "$ROOT/.env.local"
  pare_si env
}

asegurar_dependencias() {
  if [[ -d "$ROOT/node_modules" && -d "$WEB/node_modules" ]]; then return 0; fi
  info "Instalando dependencias (pnpm install). Tarda un poco la primera vez..."
  (cd "$ROOT" && pnpm install) 2>&1 | tee -a "$LOG_FILE" >/dev/null || { error "Falló pnpm install. Revisa $LOG_FILE"; exit 1; }
  pare_si deps
}

aplicar_migraciones() {
  mkdir -p "$DATA_DIR" && chmod 700 "$DATA_DIR"
  (cd "$ROOT" && DB_DRIVER=pglite PGLITE_DATA_DIR="$DATA_DIR" pnpm --filter @agency/db db:migrate) >>"$LOG_FILE" 2>&1 \
    || { error "No se pudo preparar la base local. Revisa $LOG_FILE"; exit 1; }
}

crear_propietario() {
  info ""
  info "Primera vez: crea el propietario de la aplicación."
  info "Solo necesitas un correo y una contraseña (mínimo 12 caracteres)."
  local correo clave repite
  while true; do
    read -r -p "Correo: " correo || { error "No se recibió el correo."; exit 1; }
    read -r -s -p "Contraseña: " clave || { echo; error "No se recibió la contraseña."; exit 1; }
    echo
    read -r -s -p "Repite la contraseña: " repite || { echo; error "No se recibió la contraseña."; exit 1; }
    echo
    if [[ "$clave" != "$repite" ]]; then
      aviso "Las contraseñas no coinciden. Vuelve a escribirlas."
      continue
    fi
    if (( ${#clave} < 12 )); then
      aviso "La contraseña tiene al menos 12 caracteres. Vuelve a intentarlo."
      continue
    fi
    local codigo=0
    printf '%s\n%s\n' "$correo" "$clave" | bootstrap owner >/dev/null || codigo=$?
    unset clave repite
    case "$codigo" in
      0) info "Propietario creado. La instalación está completa."; return 0 ;;
      3) aviso "Revisa los datos (el correo debe ser válido y la contraseña tener 12 a 256 caracteres)." ;;
      4) info "La instalación ya tenía propietario."; return 0 ;;
      *) error "No se pudo crear el propietario. Revisa $LOG_FILE"; exit 1 ;;
    esac
  done
}

preparar_instalacion() {
  aplicar_migraciones
  local estado
  estado="$(estado_instalacion)"
  case "$estado" in
    pending)
      crear_propietario
      estado="$(estado_instalacion)"
      ;;
    owner_created)
      info "Terminando la instalación pendiente..."
      bootstrap finish >/dev/null || { error "No se pudo terminar la instalación. Revisa $LOG_FILE"; exit 1; }
      estado="completed"
      ;;
  esac
  if [[ "$estado" != "completed" ]]; then
    error "La instalación no quedó completa (estado: ${estado:-desconocido}). Revisa $LOG_FILE"
    exit 1
  fi
  pare_si owner
}

arrancar_servidor() {
  cd "$WEB" || { error "No encuentro $WEB"; exit 1; }
  # setsid: el servidor tiene su propio grupo de procesos, así --stop y Ctrl+C paran todo lo que cuelga de él.
  # 9>&- : el servidor no hereda el lock del lanzador.
  setsid env DB_DRIVER=pglite PGLITE_DATA_DIR="$DATA_DIR" APP_URL="$APP_URL" DATA_MODE=live \
    CHANNEL_MODE=real NODE_ENV=development REALTIME_MODE=sse \
    pnpm exec next dev --port "$APP_PORT" --hostname localhost >>"$LOG_FILE" 2>&1 </dev/null 9>&- &
  SERVER_PID=$!
  printf '%s\n' "$SERVER_PID" >"$PID_FILE"
  registro "Servidor arrancado (grupo $SERVER_PID) en $APP_URL"

  info "Arrancando la app en $APP_URL (la primera compilación tarda un poco)..."
  local i
  for ((i = 0; i < 300; i++)); do
    if ! servidor_arrancado_vivo; then
      if tail -n 60 "$LOG_FILE" 2>/dev/null | grep -q "Another next dev server"; then
        error "Ya hay otro 'next dev' abierto para esta carpeta (por ejemplo, un pnpm dev). Páralo y vuelve a intentarlo."
      else
        error "La app se paró al arrancar. Revisa el log: $LOG_FILE"
      fi
      rm -f "$PID_FILE"
      exit 1
    fi
    if app_responde; then
      info "App lista: $APP_URL/acceso"
      return 0
    fi
    sleep 1
  done
  error "La app no respondió a tiempo. Revisa el log: $LOG_FILE"
  detener_servidor "$SERVER_PID"
  exit 1
}

esperar_hasta_parar() {
  info ""
  info "Para parar la app: pulsa Ctrl+C en esta ventana,"
  info "o ejecuta desde cualquier sitio: $SCRIPT_DIR/multichatgateway.sh --stop"
  info "La app sigue en marcha aunque cierres el navegador."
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
  aviso "La app se ha parado sola. Revisa el log: $LOG_FILE"
  exit 1
}

modo_arrancar() {
  comprobar_herramientas
  mkdir -p "$STATE_DIR" && chmod 700 "$STATE_DIR"

  # Algo responde en el puerto. Solo es "nuestra" app si el servidor que arrancó este lanzador sigue vivo:
  # si no, es otra aplicación y no debemos abrir el navegador contra ella ni decir que todo va bien.
  if app_responde; then
    if servidor_vivo; then
      info "La app ya está en marcha en $APP_URL. Abro el navegador."
      abrir_navegador
      exit 0
    fi
    error "Hay otra aplicación usando el puerto $APP_PORT que no arrancó este lanzador. Ciérrala y vuelve a intentarlo."
    exit 1
  fi

  exec 9>"$LOCK_FILE"
  if ! flock -n 9; then
    info "Otra ventana del lanzador está arrancando la app. Espera a que se abra el navegador."
    exit 0
  fi

  registro "---- Arranque del lanzador ----"
  info "MultiChat Gateway (puerto $APP_PORT)"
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
case "${1:-}" in
  "") modo_arrancar ;;
  --stop) modo_parar ;;
  --status) modo_estado ;;
  --dry-run) modo_simulacro ;;
  -h | --help) sed -n '2,11p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' ;;
  *) error "Opción no reconocida: $1 (usa --stop, --status, --dry-run o --help)"; exit 2 ;;
esac
