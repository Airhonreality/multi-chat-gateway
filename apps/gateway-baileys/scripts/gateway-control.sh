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
#   takeover <pid>  Toma el control de un gateway lanzado fuera de este script (p. ej. por la app web antigua):
#            verifica que el pid es el gateway de este repo (cmdline y cwd), le manda SIGTERM para que cierre la
#            captura, espera a que salga (como máximo MCG_TAKEOVER_TIMEOUT s) y solo entonces ejecuta start. Nunca
#            manda SIGKILL: si no sale a tiempo, se detiene y no arranca otro.
#
# Lock: flock sobre $MCG_RUN_DIR/gateway.lock (por defecto ~/.cache/mcg-run). Lo tiene el proceso "run" durante toda
# su vida (el descriptor se hereda por exec). Así, dos arranques simultáneos no pueden tener dos gateways.
#
# Variables:
#   MCG_OPERATOR           Obligatoria en start, restart y run: quién arranca. Se registra en el log de control.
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
  export GATEWAY_DATA_DIR="${GATEWAY_DATA_DIR:-$ROOT/apps/gateway-baileys/data}"
  # A partir de aquí la salida va al fichero del gateway. El descriptor 9 (lock) sigue abierto en el proceso.
  exec >>"$LOG_GATEWAY" 2>&1 </dev/null
  exec bash -c "$START_CMD"
}

cmd_start() {
  requerir_operador start || return 2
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

# Toma el control de un gateway antiguo (lanzado sin lock) y lo sustituye por uno con lock.
cmd_takeover() {
  local pid="${1:-}"
  requerir_operador takeover || return 2
  if [[ ! "$pid" =~ ^[0-9]+$ ]]; then
    echo "Uso: $(basename "$0") takeover <pid>" >&2
    return 2
  fi
  local gw="$ROOT/apps/gateway-baileys" cwd cmdline
  if ! pid_vivo "$pid"; then
    registrar takeover "$MCG_OPERATOR" fallo "pid=$pid no existe"
    echo "El pid $pid no existe." >&2
    return 1
  fi
  cwd="$(readlink "/proc/$pid/cwd" 2>/dev/null || true)"
  cmdline="$(tr '\0' ' ' <"/proc/$pid/cmdline" 2>/dev/null || true)"
  if [[ "$cwd" != "$gw" ]] || [[ ! "$cmdline" =~ (node|tsx).*src/index\.ts ]]; then
    registrar takeover "$MCG_OPERATOR" rechazado "pid=$pid no es el gateway de este repo (cwd=$cwd)"
    echo "No tomo el pid $pid: su cwd no es $gw o su línea de comando no es la del gateway." >&2
    return 1
  fi
  if lock_tomado; then
    registrar takeover "$MCG_OPERATOR" rechazado "ya hay un gateway con lock; pid=$pid no se toca"
    echo "Ya hay un gateway con lock. No tomo el pid $pid." >&2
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

case "${1:-}" in
  start) cmd_start ;;
  stop) cmd_stop ;;
  restart) cmd_restart ;;
  status) cmd_status ;;
  run) cmd_run ;;
  capture-close) cmd_capture_close ;;
  takeover) cmd_takeover "${2:-}" ;;
  *)
    echo "Uso: $(basename "$0") start | stop | restart | status | capture-close | takeover <pid>" >&2
    exit 2
    ;;
esac
