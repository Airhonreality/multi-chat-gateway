#!/usr/bin/env bash
# Control del WhatsApp del gateway desde la terminal, sin la web. Uso: reiniciar-whatsapp.sh reiniciar | detener | estado
# reiniciar: parada ordenada y arranque con la sesión guardada (sin QR). detener: parada ordenada y marca de parada manual.
# estado: muestra pid, si WhatsApp está conectado (último latido de app.log) y si hay parada manual. Solo acepta un subcomando.
set -uo pipefail
umask 077

export PATH="$HOME/.local/bin:$HOME/.local/share/pnpm:/usr/local/bin:$PATH"

APP_PORT="${MCG_APP_PORT:-50298}"
APP_URL="http://localhost:${APP_PORT}"

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT="${MCG_ROOT:-$(cd -- "$SCRIPT_DIR/../.." && pwd)}"
WEB="$ROOT/apps/web"
STATE_DIR="${MCG_STATE_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/multichatgateway}"

if [[ $# -ne 1 ]]; then
  echo "Uso: $(basename "$0") reiniciar | detener | estado" >&2
  exit 2
fi

case "$1" in
  reiniciar | detener | estado) ;;
  *)
    echo "Subcomando no reconocido: $1 (usa reiniciar, detener o estado)" >&2
    exit 2
    ;;
esac

if [[ ! -d "$WEB" ]]; then
  echo "No se encuentra la carpeta de la app ($WEB)." >&2
  exit 1
fi

# El script tsx usa las mismas variables que el lanzador. APP_URL es siempre este equipo.
cd "$WEB" || exit 1
MCG_REPO_DIR="$ROOT" MCG_STATE_DIR="$STATE_DIR" APP_URL="$APP_URL" \
  pnpm exec tsx "$SCRIPT_DIR/reiniciar-whatsapp.ts" "$1"
