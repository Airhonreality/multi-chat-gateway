#!/usr/bin/env bash
# Programa el próximo despertador de la ronda autónoma. Lo usa el propio agente al
# empezar y al terminar su sesión. No requiere root: solo escribe un archivo que
# vigila un servicio root (ronda-despertador-rtc.path) y que programa la alarma RTC.
#
# Uso:
#   programar-despertador.sh <minutos>   despertar dentro de N minutos (2 a 2880)
#   programar-despertador.sh --cancelar   borra el despertador (misión completa)
#   programar-despertador.sh --ver        muestra el epoch programado (vacío si no hay)
set -euo pipefail

DIR="$HOME/.local/state/ronda-autonoma/despertar"
ARCHIVO="$DIR/proximo"
mkdir -p "$DIR"
touch "$ARCHIVO"

case "${1:?uso: programar-despertador.sh <minutos> | --cancelar | --ver}" in
  --cancelar)
    : > "$ARCHIVO"
    echo "Despertador cancelado."
    ;;
  --ver)
    cat "$ARCHIVO"
    echo
    ;;
  *)
    if ! [[ "$1" =~ ^[0-9]+$ ]] || (( $1 < 2 || $1 > 2880 )); then
      echo "Minutos fuera de rango (2 a 2880): $1" >&2
      exit 2
    fi
    epoch=$(( $(date +%s) + $1 * 60 ))
    printf '%s' "$epoch" > "$ARCHIVO"
    echo "Próximo despertar: $(date -d "@$epoch" '+%F %T %Z')"
    ;;
esac
