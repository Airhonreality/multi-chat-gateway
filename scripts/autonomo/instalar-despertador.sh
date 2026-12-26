#!/usr/bin/env bash
# Instala la infraestructura root de la ronda autónoma. Se ejecuta con sudo.
#
# Instala (archivos propiedad de root, nunca enlaces al repo):
#   /usr/local/sbin/ronda-despertador-rtc                 programa la alarma RTC desde el archivo del agente
#   ronda-autonoma.timer / .service                       arranque único: 25 dic 2026, 01:00 (Bogotá)
#   ronda-despertador-rtc.path / .service                 vigila el archivo del agente y programa la alarma
#   ronda-autonoma-reanudar.service                       se arranca solo al volver de suspensión (WantedBy=suspend.target)
#
# Retira el hook antiguo de /usr/lib/systemd/system-sleep, que no lanzaba la sesión de forma fiable.
#
# Uso:
#   instalar-despertador.sh --dry-run          muestra qué se instalaría (no requiere sudo)
#   sudo instalar-despertador.sh --instalar    instala y activa
#   sudo instalar-despertador.sh --desinstalar quita todo
#   instalar-despertador.sh --estado           muestra el estado actual
#
# Limitación: el equipo debe quedar SUSPENDIDO, no apagado. La alarma RTC despierta desde suspensión.
set -uo pipefail

REPO="/home/airhon/Proyectos/multi_chat_gateway"
AUTONOMO="$REPO/scripts/autonomo"
USUARIO="airhon"
ZONA="America/Bogota"
ARRANQUE="2026-12-25 01:00:00 $ZONA"
PROXIMO="/home/$USUARIO/.local/state/ronda-autonoma/despertar/proximo"
UNIT_DIR="/etc/systemd/system"
SBIN_DEST="/usr/local/sbin/ronda-despertador-rtc"
HOOK_ANTIGUO="/usr/lib/systemd/system-sleep/ronda-autonoma"
EXEC="$AUTONOMO/ejecutar-ronda.sh"
ACCION="dry-run"

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) ACCION="dry-run" ;;
    --instalar) ACCION="instalar" ;;
    --desinstalar) ACCION="desinstalar" ;;
    --estado) ACCION="estado" ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) echo "Opción desconocida: $1" >&2; exit 2 ;;
  esac
  shift
done

generar_timer_arranque() {
cat <<EOF
[Unit]
Description=Arranque de la ronda autónoma de estabilidad (único)

[Timer]
OnCalendar=$ARRANQUE
WakeSystem=yes
Persistent=false
AccuracySec=1s
Unit=ronda-autonoma.service

[Install]
WantedBy=timers.target
EOF
}

generar_servicio_arranque() {
cat <<EOF
[Unit]
Description=Ronda autónoma de estabilidad (sesión de Claude Code)
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
User=$USUARIO
Group=$USUARIO
WorkingDirectory=$REPO
Environment=HOME=/home/$USUARIO
Environment=PATH=/home/$USUARIO/.local/bin:/home/$USUARIO/.local/share/pnpm:/usr/local/bin:/usr/bin:/bin
ExecStart=$EXEC
TimeoutStartSec=8h
EOF
}

generar_servicio_reanudacion() {
cat <<EOF
[Unit]
Description=Reanuda la ronda autónoma al volver de suspensión
After=suspend.target
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
User=$USUARIO
Group=$USUARIO
WorkingDirectory=$REPO
Environment=HOME=/home/$USUARIO
Environment=PATH=/home/$USUARIO/.local/bin:/home/$USUARIO/.local/share/pnpm:/usr/local/bin:/usr/bin:/bin
ExecStart=$EXEC --reanudacion
TimeoutStartSec=8h

[Install]
WantedBy=suspend.target
EOF
}

generar_path_despertador() {
cat <<EOF
[Unit]
Description=Vigila el despertador de la ronda autónoma

[Path]
PathChanged=$PROXIMO
Unit=ronda-despertador-rtc.service

[Install]
WantedBy=multi-user.target
EOF
}

generar_servicio_despertador() {
cat <<EOF
[Unit]
Description=Programa la alarma RTC con el despertador de la ronda autónoma

[Service]
Type=oneshot
ExecStart=$SBIN_DEST $PROXIMO
EOF
}

case "$ACCION" in
  dry-run)
    echo "# Se instalaría:"
    echo "#   $SBIN_DEST  <- $AUTONOMO/root/ronda-despertador-rtc"
    echo "#   $PROXIMO  (archivo vacío, propiedad de $USUARIO)"
    echo "#   systemd-analyze calendar:"
    systemd-analyze calendar "$ARRANQUE" 2>&1 | sed -n '2,3p'
    echo; echo "# --- ronda-autonoma.timer ---"; generar_timer_arranque
    echo; echo "# --- ronda-autonoma.service ---"; generar_servicio_arranque
    echo; echo "# --- ronda-autonoma-reanudar.service ---"; generar_servicio_reanudacion
    echo; echo "# --- ronda-despertador-rtc.path ---"; generar_path_despertador
    echo; echo "# --- ronda-despertador-rtc.service ---"; generar_servicio_despertador
    echo; echo "# Para instalar: sudo $0 --instalar"
    ;;

  instalar)
    [ "$(id -u)" -eq 0 ] || { echo "Ejecuta con sudo para instalar." >&2; exit 1; }
    [ -f "$AUTONOMO/root/ronda-despertador-rtc" ] || { echo "Falta $AUTONOMO/root/ronda-despertador-rtc" >&2; exit 1; }

    install -o root -g root -m 0755 "$AUTONOMO/root/ronda-despertador-rtc" "$SBIN_DEST"
    runuser -u "$USUARIO" -- mkdir -p "$(dirname "$PROXIMO")"
    runuser -u "$USUARIO" -- touch "$PROXIMO"

    # Retira el hook antiguo: el servicio de reanudación lo reemplaza.
    rm -f "$HOOK_ANTIGUO"

    generar_timer_arranque > "$UNIT_DIR/ronda-autonoma.timer"
    generar_servicio_arranque > "$UNIT_DIR/ronda-autonoma.service"
    generar_servicio_reanudacion > "$UNIT_DIR/ronda-autonoma-reanudar.service"
    generar_path_despertador > "$UNIT_DIR/ronda-despertador-rtc.path"
    generar_servicio_despertador > "$UNIT_DIR/ronda-despertador-rtc.service"

    systemctl daemon-reload
    systemctl enable ronda-autonoma-reanudar.service
    systemctl enable --now ronda-despertador-rtc.path
    systemctl enable --now ronda-autonoma.timer
    echo "Instalado. Arranque programado:"
    systemctl list-timers ronda-autonoma.timer --no-pager
    ;;

  desinstalar)
    [ "$(id -u)" -eq 0 ] || { echo "Ejecuta con sudo para desinstalar." >&2; exit 1; }
    systemctl disable --now ronda-autonoma.timer 2>/dev/null
    systemctl disable --now ronda-despertador-rtc.path 2>/dev/null
    systemctl disable ronda-autonoma-reanudar.service 2>/dev/null
    rm -f "$UNIT_DIR/ronda-autonoma.timer" "$UNIT_DIR/ronda-autonoma.service" \
          "$UNIT_DIR/ronda-autonoma-reanudar.service" \
          "$UNIT_DIR/ronda-despertador-rtc.path" "$UNIT_DIR/ronda-despertador-rtc.service" \
          "$SBIN_DEST" "$HOOK_ANTIGUO"
    systemctl daemon-reload
    echo "Desinstalado."
    ;;

  estado)
    systemctl list-timers ronda-autonoma.timer --no-pager 2>&1
    systemctl is-enabled ronda-autonoma-reanudar.service 2>&1
    systemctl is-enabled ronda-despertador-rtc.path 2>&1
    echo "Despertador del agente: $(cat "$PROXIMO" 2>/dev/null || echo '(no existe)')"
    echo "Alarma RTC actual: $(cat /sys/class/rtc/rtc0/wakealarm 2>/dev/null || echo '(sin alarma)')"
    ;;
esac
