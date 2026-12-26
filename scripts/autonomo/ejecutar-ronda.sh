#!/usr/bin/env bash
# Ejecutor de la ronda de estabilidad. Una sola sesión de Claude por ventana de trabajo.
#
# Quién lo llama:
#   - El timer de systemd (ronda-autonoma.timer), una vez, a la hora de arranque.
#   - El hook de reanudación (ronda-autonoma-reanudar), cada vez que el equipo despierta.
#     En ese caso solo actúa si el despertador programado por la sesión anterior ya venció.
#
# Flujo:
#   1. Compuertas: ventana de la misión, misión no completa, sin otra sesión en curso.
#   2. Alarma de respaldo a 7 h (por si la sesión se cae): programar-despertador.sh 420.
#   3. Lanza Claude con esfuerzo alto. Claude reprograma su propio despertador al terminar.
#   4. Si no hay DONE y Claude no reprogramó, pone una alarma de 60 min.
#   5. Si la misión sigue abierta, suspende el equipo; la alarma RTC lo despertará.
#
# Modo prueba: si existe el archivo bandera despertar/modo-prueba, ejecuta el prompt de
# prueba (prompt-prueba.md), ignora la ventana de fechas, no suspende y, al terminar,
# borra la bandera y cancela el despertador. No toca la misión real.
#
# Uso:
#   ejecutar-ronda.sh                  arranque desde el timer
#   ejecutar-ronda.sh --reanudacion    lo usa el hook al despertar
#   ejecutar-ronda.sh --dry-run        comprueba todo y muestra el plan, sin lanzar Claude
#   ejecutar-ronda.sh --forzar         ignora la ventana de fechas (pruebas manuales)
set -uo pipefail

# El hook de reanudación no trae el entorno del usuario: se fija aquí.
export HOME="/home/airhon"
export PATH="$HOME/.local/bin:$HOME/.local/share/pnpm:/usr/local/bin:/usr/bin:/bin:${PATH:-}"
# Sesión gráfica del usuario: permite notificaciones y acciones visibles en el escritorio.
export XDG_RUNTIME_DIR="/run/user/1000"
export DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/1000/bus"
export WAYLAND_DISPLAY="wayland-1"
export DISPLAY=":0"

REPO="/home/airhon/Proyectos/multi_chat_gateway"
AUTONOMO="$REPO/scripts/autonomo"
PROMPT_FILE="$AUTONOMO/prompt-ronda.md"
PROMPT_PRUEBA="$AUTONOMO/prompt-prueba.md"
PROGRAMAR="$AUTONOMO/programar-despertador.sh"
ESTADO="$HOME/.local/state/ronda-autonoma"
LOG_DIR="$ESTADO/logs"
DONE_FILE="$ESTADO/DONE"
LOCK_FILE="$ESTADO/ejecucion.lock"
BANDERA_PRUEBA="$ESTADO/despertar/modo-prueba"
INICIO="2026-12-25 00:00:00"        # hora de Bogotá (cuota reiniciada)
FIN="2026-12-31 23:59:59"           # plazo máximo de la misión
ESFUERZO="${RONDA_ESFUERZO:-high}"
DURACION_MAX="${RONDA_DURACION_MAX:-6h}"
ALARMA_RESPALDO_MIN=420             # 7 h: más que la duración máxima de la sesión
ALARMA_CAIDA_MIN=60                 # si la sesión se cayó sin reprogramar
ALARMA_RESPALDO_PRUEBA_MIN=30

DRY_RUN=0; FORZAR=0; REANUDACION=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --forzar) FORZAR=1 ;;
    --reanudacion) REANUDACION=1 ;;
    *) echo "Opción desconocida: $arg" >&2; exit 2 ;;
  esac
done

PRUEBA=0
[ -f "$BANDERA_PRUEBA" ] && PRUEBA=1

mkdir -p "$LOG_DIR"
LOG="$LOG_DIR/$(date +%F-%H%M%S)$([ $PRUEBA -eq 1 ] && echo -prueba).log"
registrar() { printf '[%s] %s\n' "$(date '+%F %T')" "$*" | tee -a "$LOG"; }

# Comprobaciones previas
if [ "$(id -u)" -eq 0 ]; then
  echo "No ejecutar como root: Claude Code rechaza --dangerously-skip-permissions como root." >&2
  exit 2
fi
for req in claude git timeout flock systemctl; do
  command -v "$req" >/dev/null 2>&1 || { registrar "FALTA: $req no está en PATH"; exit 3; }
done
PROMPT_USADO="$PROMPT_FILE"
# La bandera puede llevar la palabra "espera": entonces la sesión de prueba permanece
# 7 minutos sin actividad (para probar que la suspensión por inactividad no la corta).
[ $PRUEBA -eq 1 ] && PROMPT_USADO="$PROMPT_PRUEBA"
[ $PRUEBA -eq 1 ] && grep -q espera "$BANDERA_PRUEBA" && PROMPT_USADO="$AUTONOMO/prompt-prueba-espera.md"
[ -f "$PROMPT_USADO" ] || { registrar "FALTA el prompt: $PROMPT_USADO"; exit 4; }
[ -x "$PROGRAMAR" ] || { registrar "FALTA o no es ejecutable: $PROGRAMAR"; exit 4; }
cd "$REPO" || { registrar "FALTA el repo: $REPO"; exit 5; }

[ $PRUEBA -eq 1 ] && registrar "MODO PRUEBA activo (bandera $BANDERA_PRUEBA)."

# 1. Compuertas (la prueba se salta la ventana de fechas)
if [ "$FORZAR" -eq 0 ] && [ $PRUEBA -eq 0 ]; then
  ahora=$(TZ=America/Bogota date +%s)
  if [ "$ahora" -lt "$(TZ=America/Bogota date -d "$INICIO" +%s)" ]; then
    registrar "Antes de la ventana ($INICIO Bogotá). No se ejecuta."; exit 0
  fi
  if [ "$ahora" -gt "$(TZ=America/Bogota date -d "$FIN" +%s)" ]; then
    registrar "Plazo vencido ($FIN Bogotá). No se ejecuta."; exit 0
  fi
fi

if [ -f "$DONE_FILE" ] && [ $PRUEBA -eq 0 ]; then
  registrar "Misión completa ($(cat "$DONE_FILE")). No se ejecuta."; exit 0
fi

# En reanudación: solo si el despertador programado ya venció (con 10 min de margen).
if [ "$REANUDACION" -eq 1 ]; then
  programado=$("$PROGRAMAR" --ver | tr -d '[:space:]')
  if [ -z "$programado" ]; then
    registrar "Reanudación sin despertador programado. No se ejecuta."; exit 0
  fi
  if [ "$(date +%s)" -lt $(( programado - 600 )) ]; then
    registrar "Reanudación antes de la hora programada ($(date -d "@$programado" '+%F %T')). No se ejecuta."; exit 0
  fi
fi

# 4. Candado: nunca dos sesiones a la vez
exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  registrar "Ya hay una sesión en curso. Esta activación se omite."; exit 0
fi

registrar "Inicio. Repo: $REPO · Rama: $(git branch --show-current) · Esfuerzo: $ESFUERZO · Máx.: $DURACION_MAX"
registrar "Claude: $(claude --version 2>/dev/null | head -1) · Prompt: $(basename "$PROMPT_USADO") · Log: $LOG"

if [ "$DRY_RUN" -eq 1 ]; then
  registrar "DRY-RUN: no se lanza Claude. Plan:"
  registrar "  1) $PROGRAMAR $ALARMA_RESPALDO_MIN"
  registrar "  2) timeout $DURACION_MAX claude -p <$(basename "$PROMPT_USADO")> --dangerously-skip-permissions --effort $ESFUERZO"
  registrar "  3) si no hay DONE: $PROGRAMAR $ALARMA_CAIDA_MIN (solo si la sesión no reprogramó) y suspender"
  exit 0
fi

# 2. Alarma de respaldo antes de empezar
respaldo_min=$ALARMA_RESPALDO_MIN
[ $PRUEBA -eq 1 ] && respaldo_min=$ALARMA_RESPALDO_PRUEBA_MIN
"$PROGRAMAR" "$respaldo_min" | tee -a "$LOG"
RESPALDO=$("$PROGRAMAR" --ver | tr -d '[:space:]')

# 3. Sesión única. systemd-inhibit impide que el equipo se suspenda durante el trabajo.
# Desde un servicio del sistema puede negarse (requiere autenticación interactiva): en ese
# caso la sesión corre igual y el registro lo indica. Nunca se omite Claude por esto.
PROMPT="$(cat "$PROMPT_USADO")"
# Comando de la sesión: un bloqueo de suspensión por inactividad, y Claude con el registro.
CMD_SESION=(bash -c 'exec timeout "$1" claude -p "$(cat "$2")" --dangerously-skip-permissions --effort "$3" >>"$4" 2>&1' _ "$DURACION_MAX" "$PROMPT_USADO" "$ESFUERZO" "$LOG")
UNIDAD="ronda-sesion-$(date +%s)"
# La comprobación se hace ANTES de lanzar Claude: si el gestor de usuario responde, la sesión
# corre una sola vez dentro de él (sin respaldo, para no duplicar una sesión).
if systemctl --user show-environment >/dev/null 2>&1; then
  systemd-run --user --quiet --collect --wait --unit="$UNIDAD" --working-directory="$REPO" \
    -E HOME="$HOME" -E PATH="$PATH" -E XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" \
    systemd-inhibit --what=sleep:idle --who="ronda-autonoma" --why="Ronda de estabilidad en curso" \
    "${CMD_SESION[@]}"
  RC=$?
else
  registrar "Aviso: no hay gestor de usuario disponible. La sesión corre sin bloquear la suspensión."
  timeout "$DURACION_MAX" claude -p "$PROMPT" --dangerously-skip-permissions --effort "$ESFUERZO" >>"$LOG" 2>&1
  RC=$?
fi

case "$RC" in
  0)   registrar "Sesión terminada." ;;
  124) registrar "Se agotó el tiempo de la sesión ($DURACION_MAX)." ;;
  *)   registrar "Claude terminó con código $RC (¿cuota agotada?)." ;;
esac

# Cierre de la prueba. Con la bandera "suspender", la prueba sigue el camino real de cierre:
# despertador de 2 minutos y suspensión. Sin esa palabra, no suspende y limpia todo.
if [ $PRUEBA -eq 1 ] && ! grep -q suspender "$BANDERA_PRUEBA" 2>/dev/null; then
  rm -f "$BANDERA_PRUEBA"
  "$PROGRAMAR" --cancelar | tee -a "$LOG"
  registrar "Prueba terminada. Bandera retirada y despertador cancelado. Log: $LOG"
  exit 0
fi
if [ $PRUEBA -eq 1 ]; then
  # Antes de suspender se retira la bandera: al despertar, la unidad no debe repetir la prueba.
  rm -f "$BANDERA_PRUEBA"
  "$PROGRAMAR" 2 | tee -a "$LOG"
  registrar "Prueba de suspensión: despertador a 2 minutos. Se continúa con el cierre real."
fi

# 4. Cierre
if [ -f "$DONE_FILE" ]; then
  registrar "Misión completa: $(cat "$DONE_FILE"). Se cancela el despertador."
  "$PROGRAMAR" --cancelar | tee -a "$LOG"
  exit 0
fi

actual=$("$PROGRAMAR" --ver | tr -d '[:space:]')
if [ "$actual" = "$RESPALDO" ]; then
  registrar "La sesión no reprogramó su despertador. Se pone una alarma de $ALARMA_CAIDA_MIN min."
  "$PROGRAMAR" "$ALARMA_CAIDA_MIN" | tee -a "$LOG"
fi

# 5. Suspender: la alarma RTC lo despertará y el hook lanzará la siguiente sesión.
registrar "Misión abierta. Suspendiendo el equipo hasta el despertador."
# La suspensión se pide desde la sesión de usuario (como el bloqueo). Si no hay gestor de
# usuario, se intenta directamente. Si ambas fallan, la alarma queda programada igualmente.
if systemctl --user show-environment >/dev/null 2>&1 && \
   systemd-run --user --quiet --wait --collect --unit="ronda-suspender-$(date +%s)" systemctl suspend >>"$LOG" 2>&1; then
  registrar "Suspensión solicitada desde la sesión de usuario."
elif systemctl suspend >>"$LOG" 2>&1; then
  registrar "Suspensión solicitada directamente."
else
  registrar "No se pudo suspender (revisar permisos de logind). La alarma queda programada."
fi
registrar "Log: $LOG"
exit 0
