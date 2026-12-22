#!/usr/bin/env bash
# Control del gateway de WhatsApp (Baileys). Es el único dueño del arranque: ninguna otra ruta debe lanzar el proceso.
#
# Subcomandos:
#   start    Arranca el gateway en segundo plano (ejecuta "run" con setsid) y confirma que tomó el lock.
#   stop     Para el gateway (SIGTERM al grupo de procesos) y espera a que suelte el lock.
#   restart  stop + start.
#   status   Muestra si el gateway está en marcha según el lock, y los procesos src/index.ts que no tienen lock.
#   run      Proceso del gateway en primer plano: toma el lock, escribe su pid, manda stdout/stderr a gateway.log
#            y ejecuta el comando de arranque con exec (el pid no cambia). Lo usan start y la app web.
#   capture-close  Pide al gateway vivo que selle la captura de la primera conexión (cierre explícito con operador).
#            Deja una petición en la raíz de capturas y espera la respuesta del gateway. Nunca cierra por silencio.
#   token-init  Crea <GATEWAY_DATA_DIR>/control-token si falta (32 bytes aleatorios, 0600). Nunca lo sobrescribe ni lo imprime.
#            Ya no hace falta antes de start: start, restart, takeover y run crean el token si falta.
#   takeover <pid>  Toma el control del gateway. Con el lock tomado (gestionado por este script), el pid debe estar en
#            el grupo de procesos del gateway y se manda SIGTERM al grupo entero (pnpm y su node hijo). Sin lock
#            (legado, lanzado fuera de este script), el pid debe ser el gateway de este repo (cwd y línea de comando)
#            y se manda SIGTERM solo a ese pid. En ambos casos espera como máximo MCG_TAKEOVER_TIMEOUT s y después
#            ejecuta start bajo lock. Nunca manda SIGKILL.
#
# Lock: flock sobre $MCG_RUN_DIR/gateway.lock (por defecto ~/.cache/mcg-run). Lo tiene el proceso "run" durante toda
# su vida (el descriptor se hereda por exec). Así, dos arranques simultáneos no pueden tener dos gateways.
#
# Token de control (D47): <GATEWAY_DATA_DIR>/control-token (0600, 32 caracteres o más). start, restart, takeover y run lo
# crean si falta, con el mismo módulo que usa el gateway (scripts/control-token.ts). Si el fichero existe pero no es
# utilizable, no paran ni arrancan nada: muestran el motivo y no lo corrigen. El valor nunca se imprime. run exporta
# GATEWAY_CONTROL_TOKEN desde ese fichero si la variable no está definida.
#
# Variables:
#   MCG_OPERATOR           Obligatoria en start, restart y run: quién arranca. Se registra en el log de control.
#   MCG_GATEWAY_PORT       Puerto del gateway (perfil de prueba aparte, ver docs/launcher-perfil-limpio.md). Si está
#                          definida y es válida, run la exporta como PORT. Sin ella no se toca PORT: el gateway usa 8080.
#   MCG_ROOT               Raíz del repo (por defecto, la que contiene este script). El comando se ejecuta desde aquí.
#   MCG_RUN_DIR            Lock y pidfile (por defecto ~/.cache/mcg-run).
#   MCG_STATE_DIR          Logs (por defecto ~/.local/state/multichatgateway): gateway.log y gateway-control.log.
#   MCG_GATEWAY_START_CMD  Comando de arranque. Por defecto el de hoy: pnpm --filter gateway-baileys exec tsx src/index.ts.
#                          Solo para pruebas: sustituirlo no toca el gateway real.
#   GATEWAY_DATA_DIR       Carpeta de datos del gateway (por defecto <repo>/apps/gateway-baileys/data).
#   MCG_CAPTURE_DIR        Raíz de capturas (por defecto ~/.local/share/multi_chat_gateway/captures). Debe ser la misma
#                          que usa el gateway: por ella viajan la petición y la respuesta de capture-close.
#   MCG_CAPTURE_CLOSE_TIMEOUT  Segundos que espera capture-close la respuesta del gateway (por defecto 60).
#   MCG_TAKEOVER_TIMEOUT       Segundos que espera takeover a que el proceso antiguo salga tras SIGTERM (por defecto 30).
#
# El log de control solo registra quién, cuándo, qué y el resultado. Nunca registra el entorno ni secretos.
set -uo pipefail
umask 077

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT="${MCG_ROOT:-$(cd -- "$SCRIPT_DIR/../../.." && pwd)}"
GW_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"
TOKEN_CONTROL=""
export GATEWAY_DATA_DIR="${GATEWAY_DATA_DIR:-$ROOT/apps/gateway-baileys/data}"
# Temporales fuera de /tmp (es RAM, D11): tsx y pnpm escriben ahí si no hay TMPDIR. Si el entorno no lo trae o apunta a
# /tmp, se usa la carpeta de trabajo. Vale para todos los subcomandos, también para la lectura del token.
case "${TMPDIR:-}" in
  ""|/tmp|/tmp/*) export TMPDIR="$HOME/.cache/mcg-work/tmp" ;;
esac
RUN_DIR="${MCG_RUN_DIR:-$HOME/.cache/mcg-run}"
STATE_DIR="${MCG_STATE_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/multichatgateway}"
LOCK="$RUN_DIR/gateway.lock"
PIDFILE="$RUN_DIR/gateway.pid"
LOG_GATEWAY="$STATE_DIR/gateway.log"
LOG_CONTROL="$STATE_DIR/gateway-control.log"
START_CMD="${MCG_GATEWAY_START_CMD:-pnpm --filter gateway-baileys exec tsx src/index.ts}"
EX_TEMPFAIL=75

registrar() {
  # accion operador resultado detalle
  mkdir -p "$STATE_DIR" 2>/dev/null || return 0
  printf '%s\taccion=%s\toperador=%s\tresultado=%s\t%s\n' "$(date -Iseconds)" "$1" "$2" "$3" "$4" >>"$LOG_CONTROL"
}

# Puerto del gateway de MCG_GATEWAY_PORT: entero entre 1 y 65535. Vacía o ausente no se valida (no hay nada que exportar).
puerto_gateway_valido() {
  local p="$1"
  [[ "$p" =~ ^[0-9]{1,5}$ ]] && (( 10#$p >= 1 && 10#$p <= 65535 ))
}

requerir_operador() {
  local accion="$1"
  if [[ -z "${MCG_OPERATOR:-}" ]]; then
    echo "MCG_OPERATOR es obligatoria para $accion (indica quién lo arranca o reinicia)." >&2
    return 2
  fi
  if [[ ! "$MCG_OPERATOR" =~ ^[A-Za-z0-9._@-]{1,64}$ ]]; then
    echo "MCG_OPERATOR no es válida (solo letras, números, . _ @ -, hasta 64 caracteres)." >&2
    return 2
  fi
}

# Token de control (D47). El creador y el lector son scripts/control-token.ts, el mismo módulo que usa el gateway: este
# script no abre el fichero. El CLI escribe el token solo en su salida estándar (que se captura) y los avisos y motivos
# en stderr, sin contenido. Si falta tsx (no hay dependencias instaladas), falla con un mensaje.
token_cli() {
  local tsx="$GW_DIR/node_modules/.bin/tsx"
  if [[ ! -x "$tsx" ]]; then
    echo "Falta $tsx: instala las dependencias del gateway (pnpm install)." >&2
    return 1
  fi
  mkdir -p "$TMPDIR" 2>/dev/null || true
  "$tsx" "$SCRIPT_DIR/control-token.ts" "$@"
}

# Asegura el token antes de parar o arrancar nada (D47): lo crea si falta, con el mismo módulo que usa el gateway, y se
# niega si el fichero existe pero no es utilizable (no lo corrige ni lo sustituye). Deja TOKEN_CONTROL con el token
# (solo lo usa run). Si lo crea, lo registra en el log de control con la acción que lo pidió ($1). Devuelve 1 si no es
# utilizable; el CLI ya ha dicho por qué.
asegurar_token_control() {
  local accion="$1" salida codigo
  salida="$(token_cli asegurar)"
  codigo=$?
  case "$codigo" in
    0) ;;
    3) registrar token-init "$MCG_OPERATOR" ok "estado=creado desde=$accion" ;;
    *) return 1 ;;
  esac
  TOKEN_CONTROL="$salida"
}

# Exporta GATEWAY_CONTROL_TOKEN desde el fichero si la variable no está definida. Si está definida y no coincide, avisa
# sin mostrar ningún valor: el gateway usa siempre el del fichero.
exportar_token_control() {
  local token="$1"
  if [[ -z "${GATEWAY_CONTROL_TOKEN:-}" ]]; then
    export GATEWAY_CONTROL_TOKEN="$token"
  elif [[ "$GATEWAY_CONTROL_TOKEN" != "$token" ]]; then
    echo "Aviso: GATEWAY_CONTROL_TOKEN no coincide con el token de control del fichero; el gateway usa el del fichero." >&2
  fi
}

# true si otro proceso tiene el lock. Sondeo no bloqueante: si lo conseguimos, lo soltamos al salir del subshell.
lock_tomado() {
  mkdir -p "$RUN_DIR"
  if ( exec 8>>"$LOCK" && flock -n 8 ); then
    return 1
  fi
  return 0
}

pid_archivo() {
  local pid
  pid="$(cat "$PIDFILE" 2>/dev/null || true)"
  [[ "$pid" =~ ^[0-9]+$ ]] && echo "$pid"
}

pid_vivo() {
  local pid="$1" estado
  kill -0 "$pid" 2>/dev/null || return 1
  estado="$(awk '{print $3}' "/proc/$pid/stat" 2>/dev/null || true)"
  [[ "$estado" != "Z" ]]
}

# Procesos src/index.ts de este repo que no tienen lock (lanzados antes de existir este script, p. ej. por la app web).
# Solo lectura. Se identifica por el directorio de trabajo del gateway, así que no toca procesos de otros repos.
procesos_sin_lock() {
  local pid cwd gw="$ROOT/apps/gateway-baileys" out=""
  for pid in $(pgrep -f 'src/index.ts' 2>/dev/null || true); do
    [[ "$pid" == "$$" ]] && continue
    cwd="$(readlink "/proc/$pid/cwd" 2>/dev/null || true)"
    [[ "$cwd" == "$gw" ]] && out="$out $pid"
  done
  echo "${out# }"
}

# Proceso del gateway en primer plano. Lo lanza start con setsid, o la app web directamente.
cmd_run() {
  requerir_operador run || return 2
  if [[ -n "${MCG_GATEWAY_PORT:-}" ]]; then
    if ! puerto_gateway_valido "$MCG_GATEWAY_PORT"; then
      registrar run "$MCG_OPERATOR" rechazado "MCG_GATEWAY_PORT no válido"
      echo "MCG_GATEWAY_PORT no es un puerto válido (de 1 a 65535). No arranco el gateway." >&2
      return 2
    fi
    export PORT="$((10#$MCG_GATEWAY_PORT))"
  fi
  # Se asegura el token antes de tomar el lock: sin token utilizable no hay gateway que arrancar (D47).
  if ! asegurar_token_control run; then
    registrar run "$MCG_OPERATOR" rechazado "sin token de control utilizable"
    return 1
  fi
  mkdir -p "$RUN_DIR" "$STATE_DIR"
  exec 9>>"$LOCK"
  if ! flock -n 9; then
    registrar run "$MCG_OPERATOR" rechazado "lock ocupado: ya hay un gateway en marcha"
    echo "Ya hay un gateway en marcha (lock ocupado)." >&2
    return "$EX_TEMPFAIL"
  fi
  local externos
  externos="$(procesos_sin_lock)"
  if [[ -n "$externos" ]]; then
    registrar run "$MCG_OPERATOR" rechazado "proceso sin lock: $externos"
    echo "Hay un gateway de este repo sin lock (pid $externos). Páralo antes." >&2
    return "$EX_TEMPFAIL"
  fi
  printf '%s\n' "$$" >"$PIDFILE"
  registrar run "$MCG_OPERATOR" ok "pid=$$"
  cd "$ROOT" || return 1
  exportar_token_control "$TOKEN_CONTROL"
  # Raíz de capturas fijada para la vinculación en curso (D19). Si el entorno no la define, se usa la del fichero,
  # para que cualquier arranque (también el de la app web) reanude la misma captura y no la antigua.
  if [[ -z "${MCG_CAPTURE_DIR:-}" && -s "$GATEWAY_DATA_DIR/captura-raiz" ]]; then
    export MCG_CAPTURE_DIR="$(cat "$GATEWAY_DATA_DIR/captura-raiz")"
  fi
  # La carpeta fría se indexa por nombre de captura: se aísla igual que la raíz (la de 01:16 ya tiene un checkpoint).
  if [[ -z "${MCG_CAPTURE_COLD_DIR:-}" && -s "$GATEWAY_DATA_DIR/captura-fria" ]]; then
    export MCG_CAPTURE_COLD_DIR="$(cat "$GATEWAY_DATA_DIR/captura-fria")"
  fi
  mkdir -p "$TMPDIR"
  # A partir de aquí la salida va al fichero del gateway. El descriptor 9 (lock) sigue abierto en el proceso.
  exec >>"$LOG_GATEWAY" 2>&1 </dev/null
  exec bash -c "$START_CMD"
}

cmd_start() {
  requerir_operador start || return 2
  if [[ -n "${MCG_GATEWAY_PORT:-}" ]] && ! puerto_gateway_valido "$MCG_GATEWAY_PORT"; then
    registrar start "$MCG_OPERATOR" rechazado "MCG_GATEWAY_PORT no válido"
    echo "MCG_GATEWAY_PORT no es un puerto válido (de 1 a 65535). No arranco el gateway." >&2
    return 1
  fi
  if ! asegurar_token_control start; then
    registrar start "$MCG_OPERATOR" rechazado "sin token de control utilizable"
    return 1
  fi
  if lock_tomado; then
    registrar start "$MCG_OPERATOR" rechazado "ya en marcha"
    echo "Ya hay un gateway en marcha (pid $(pid_archivo || echo desconocido))." >&2
    return 1
  fi
  local externos
  externos="$(procesos_sin_lock)"
  if [[ -n "$externos" ]]; then
    registrar start "$MCG_OPERATOR" fallo "proceso sin lock: $externos"
    echo "No arranco: hay un gateway de este repo sin lock (pid $externos). Páralo antes; start no duplica el proceso." >&2
    return 1
  fi
  mkdir -p "$STATE_DIR"
  setsid bash "$SCRIPT_DIR/gateway-control.sh" run </dev/null >>"$LOG_GATEWAY" 2>&1 &
  local hijo=$!
  local i
  for ((i = 0; i < 50; i++)); do
    if [[ "$(pid_archivo || true)" == "$hijo" ]] && lock_tomado; then
      registrar start "$MCG_OPERATOR" ok "pid=$hijo"
      echo "Gateway arrancado (pid $hijo). Salida: $LOG_GATEWAY"
      return 0
    fi
    if ! pid_vivo "$hijo"; then
      registrar start "$MCG_OPERATOR" fallo "el proceso terminó sin tomar el lock (ver $LOG_GATEWAY)"
      echo "No arrancó: el proceso terminó sin tomar el lock. Revisa $LOG_GATEWAY." >&2
      return 1
    fi
    sleep 0.1
  done
  registrar start "$MCG_OPERATOR" fallo "tiempo agotado esperando el lock"
  echo "No arrancó: tiempo agotado esperando el lock." >&2
  return 1
}

cmd_stop() {
  local operador="${MCG_OPERATOR:-$(id -un)}"
  if ! lock_tomado; then
    rm -f "$PIDFILE"
    registrar stop "$operador" ok "no estaba en marcha"
    echo "Gateway parado (no estaba en marcha)."
    return 0
  fi
  local pid
  pid="$(pid_archivo || true)"
  if [[ -z "$pid" ]] || ! pid_vivo "$pid"; then
    registrar stop "$operador" fallo "lock tomado sin pid vivo; no se mata nada"
    echo "Lock tomado pero sin pid vivo en $PIDFILE. No mato nada." >&2
    return 1
  fi
  kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
  local i
  for ((i = 0; i < 200; i++)); do
    if ! lock_tomado; then
      # El lock lo libera el proceso "run" al salir, pero sus hijos (pnpm y node) pueden tardar un poco más en cerrar.
      # Se espera a que no quede ninguno: si no, start los toma por procesos sin lock y se niega a arrancar.
      local j
      for ((j = 0; j < 200; j++)); do
        [[ -z "$(procesos_sin_lock)" ]] && break
        sleep 0.1
      done
      rm -f "$PIDFILE"
      registrar stop "$operador" ok "pid=$pid"
      echo "Gateway parado (pid $pid)."
      return 0
    fi
    sleep 0.1
  done
  registrar stop "$operador" fallo "pid=$pid no terminó en 20 s"
  echo "El gateway (pid $pid) no terminó en 20 s." >&2
  return 1
}

cmd_restart() {
  requerir_operador restart || return 2
  # Se asegura antes de parar: con un token no utilizable, el restart dejaría el gateway parado (D47).
  if ! asegurar_token_control restart; then
    registrar restart "$MCG_OPERATOR" rechazado "sin token de control utilizable"
    return 1
  fi
  cmd_stop >/dev/null || true
  local r=0
  cmd_start || r=$?
  registrar restart "$MCG_OPERATOR" "$([[ $r -eq 0 ]] && echo ok || echo fallo)" "start=$r"
  return "$r"
}

cmd_status() {
  if lock_tomado; then
    echo "Gateway en marcha (pid $(pid_archivo || echo desconocido), lock tomado)."
  else
    echo "Gateway parado (lock libre)."
  fi
  local externos
  externos="$(procesos_sin_lock)"
  if ! lock_tomado && [[ -n "$externos" ]]; then
    echo "Aviso: gateway de este repo sin lock (lanzado fuera de gateway-control.sh): pid $externos"
  fi
}

# Cierre explícito de la captura: deja una petición que el gateway atiende (RawCaptureSession.capturaClose) y espera
# su respuesta con el mismo id. Requiere el gateway en marcha: sin lock no hay quien selle nada.
cmd_capture_close() {
  requerir_operador capture-close || return 2
  if ! lock_tomado; then
    registrar capture-close "$MCG_OPERATOR" rechazado "gateway parado: nadie atiende el cierre"
    echo "El gateway no está en marcha: no hay proceso que selle la captura." >&2
    return 1
  fi
  local raiz="${MCG_CAPTURE_DIR:-$HOME/.local/share/multi_chat_gateway/captures}"
  if [[ ! -d "$raiz" ]]; then
    registrar capture-close "$MCG_OPERATOR" fallo "no hay capturas en $raiz"
    echo "No hay ninguna captura que cerrar ($raiz)." >&2
    return 1
  fi
  local id="cierre-$(date +%s%N)-$$"
  local solicitud="$raiz/cierre.solicitud.json" resultado="$raiz/cierre.resultado.json"
  if ! printf '{"id":"%s","operador":"%s"}\n' "$id" "$MCG_OPERATOR" >"$solicitud.tmp" || ! mv -f "$solicitud.tmp" "$solicitud"; then
    registrar capture-close "$MCG_OPERATOR" fallo "no pude escribir la petición en $raiz"
    echo "No pude escribir la petición en $raiz." >&2
    return 1
  fi
  local timeout="${MCG_CAPTURE_CLOSE_TIMEOUT:-60}" i linea=""
  for ((i = 0; i < timeout * 10; i++)); do
    if [[ -f "$resultado" ]] && grep -q "\"id\":\"$id\"" "$resultado"; then
      linea="$(cat "$resultado")"
      break
    fi
    sleep 0.1
  done
  if [[ -z "$linea" ]]; then
    registrar capture-close "$MCG_OPERATOR" fallo "sin respuesta del gateway en ${timeout} s (id=$id)"
    echo "El gateway no respondió en ${timeout} s. Revisa $LOG_GATEWAY." >&2
    return 1
  fi
  local estado
  estado="$(grep -o '"estado":"[a-z_]*"' <<<"$linea" | head -1 | cut -d'"' -f4)"
  echo "$linea"
  if [[ "$estado" == "sellada" ]]; then
    registrar capture-close "$MCG_OPERATOR" ok "id=$id estado=sellada"
    return 0
  fi
  registrar capture-close "$MCG_OPERATOR" fallo "id=$id estado=${estado:-desconocido}"
  return 1
}

# Grupo de procesos (pgid) de un pid, leído de /proc/<pid>/stat. Tras el ")" van: estado, ppid, pgrp.
pgid_de() {
  sed 's/^.*) //' "/proc/$1/stat" 2>/dev/null | awk '{print $3}'
}

# Takeover de un gateway gestionado (lock tomado). El pid del pidfile es la cabeza de su grupo (lo crea setsid), y el
# node real cuelga de un envoltorio (pnpm) dentro de ese mismo grupo. Por eso se señaliza el grupo entero, no un pid.
takeover_gestionado() {
  local pid="$1" gestor pgid timeout="${MCG_TAKEOVER_TIMEOUT:-30}" i
  gestor="$(pid_archivo || true)"
  if [[ -z "$gestor" ]] || ! pid_vivo "$gestor"; then
    registrar takeover "$MCG_OPERATOR" fallo "lock tomado sin pid vivo en el pidfile"
    echo "Lock tomado pero sin pid vivo en $PIDFILE. No mato nada." >&2
    return 1
  fi
  pgid="$(pgid_de "$pid")"
  if [[ "$pgid" != "$gestor" ]]; then
    registrar takeover "$MCG_OPERATOR" rechazado "pid=$pid no está en el grupo del gateway (grupo $gestor)"
    echo "El pid $pid no es del gateway en marcha (grupo $gestor). No lo toco." >&2
    return 1
  fi
  if ! kill -TERM -- "-$gestor" 2>/dev/null; then
    registrar takeover "$MCG_OPERATOR" fallo "grupo=$gestor: no se pudo enviar SIGTERM"
    echo "No pude enviar SIGTERM al grupo $gestor." >&2
    return 1
  fi
  for ((i = 0; i < timeout * 10; i++)); do
    if ! lock_tomado; then
      registrar takeover "$MCG_OPERATOR" ok "grupo=$gestor pid=$pid terminó tras SIGTERM"
      echo "Grupo $gestor terminado. Arranco el gateway bajo control."
      cmd_start
      return $?
    fi
    sleep 0.1
  done
  registrar takeover "$MCG_OPERATOR" fallo "grupo=$gestor no terminó en ${timeout} s tras SIGTERM; no se fuerza"
  echo "El grupo $gestor no terminó en ${timeout} s tras SIGTERM. No lo fuerzo ni arranco otro." >&2
  return 1
}

# Toma el control de un gateway: gestionado (lock tomado, se señaliza su grupo) o legado (sin lock, se verifica el
# proceso y se señala solo ese pid), y en ambos casos arranca de nuevo bajo lock al terminar.
cmd_takeover() {
  local pid="${1:-}"
  requerir_operador takeover || return 2
  if [[ ! "$pid" =~ ^[0-9]+$ ]]; then
    echo "Uso: $(basename "$0") takeover <pid>" >&2
    return 2
  fi
  # Antes de señalizar nada: si el arranque posterior no puede tener token utilizable, el proceso antiguo no se toca (D47).
  if ! asegurar_token_control takeover; then
    registrar takeover "$MCG_OPERATOR" rechazado "sin token de control utilizable"
    return 1
  fi
  if ! pid_vivo "$pid"; then
    registrar takeover "$MCG_OPERATOR" fallo "pid=$pid no existe"
    echo "El pid $pid no existe." >&2
    return 1
  fi
  if lock_tomado; then
    takeover_gestionado "$pid"
    return $?
  fi
  local gw="$ROOT/apps/gateway-baileys" cwd cmdline
  cwd="$(readlink "/proc/$pid/cwd" 2>/dev/null || true)"
  cmdline="$(tr '\0' ' ' <"/proc/$pid/cmdline" 2>/dev/null || true)"
  if [[ "$cwd" != "$gw" ]] || [[ ! "$cmdline" =~ (node|tsx).*src/index\.ts ]]; then
    registrar takeover "$MCG_OPERATOR" rechazado "pid=$pid no es el gateway de este repo (cwd=$cwd)"
    echo "No tomo el pid $pid: su cwd no es $gw o su línea de comando no es la del gateway." >&2
    return 1
  fi
  local timeout="${MCG_TAKEOVER_TIMEOUT:-30}" i
  if ! kill -TERM "$pid" 2>/dev/null; then
    registrar takeover "$MCG_OPERATOR" fallo "pid=$pid: no se pudo enviar SIGTERM"
    echo "No pude enviar SIGTERM al pid $pid." >&2
    return 1
  fi
  for ((i = 0; i < timeout * 10; i++)); do
    if ! pid_vivo "$pid"; then
      registrar takeover "$MCG_OPERATOR" ok "pid=$pid terminó tras SIGTERM"
      echo "Pid $pid terminado. Arranco el gateway bajo control."
      cmd_start
      return $?
    fi
    sleep 0.1
  done
  registrar takeover "$MCG_OPERATOR" fallo "pid=$pid no terminó en ${timeout} s tras SIGTERM; no se fuerza"
  echo "El pid $pid no terminó en ${timeout} s tras SIGTERM. No lo fuerzo ni arranco otro." >&2
  return 1
}

# Crea el token de control si falta (D47). Nunca lo sobrescribe ni lo imprime: solo dice si se creó o ya existía.
cmd_token_init() {
  requerir_operador token-init || return 2
  local salida
  if ! salida="$(token_cli crear)"; then
    registrar token-init "$MCG_OPERATOR" fallo "no se pudo crear el token de control"
    return 1
  fi
  registrar token-init "$MCG_OPERATOR" ok "estado=${salida%%:*}"
  echo "$salida"
}

case "${1:-}" in
  start) cmd_start ;;
  stop) cmd_stop ;;
  restart) cmd_restart ;;
  status) cmd_status ;;
  run) cmd_run ;;
  capture-close) cmd_capture_close ;;
  takeover) cmd_takeover "${2:-}" ;;
  token-init) cmd_token_init ;;
  *)
    echo "Uso: $(basename "$0") start | stop | restart | status | capture-close | takeover <pid> | token-init" >&2
    exit 2
    ;;
esac
