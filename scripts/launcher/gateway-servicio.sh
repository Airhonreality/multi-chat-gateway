#!/usr/bin/env bash
# Arranque del gateway de WhatsApp como servicio de usuario. Lo ejecuta systemd (ver install-gateway-service.sh).
#
# Reglas:
# - No recibe código, secretos ni rutas sensibles por la línea de comandos. La URL de la app llega por APP_URL
#   (la escribe el instalador en la unidad, copiada de apps/web/.env.local; no es un secreto).
# - Con configuración guardada (gateway.json) arranca el gateway normalmente.
# - Sin configuración, arranca igualmente: el gateway pide un código de alta a APP_URL, lo imprime en el journal
#   y espera a que el operador lo apruebe en Canales (ADR-017). Por eso necesita APP_URL.
# - Sin APP_URL no puede pedir el código: sale con 78 (error de configuración, sin reintentos; ver la unidad).
# - Su salida va al journal de systemd (journalctl --user -u multichatgateway-gateway).
set -uo pipefail
umask 077

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
GW="$ROOT/apps/gateway-baileys"
DATA="${GATEWAY_DATA_DIR:-$GW/data}"

# Código de salida de configuración incompleta. La unidad lo pone en RestartPreventExitStatus.
EXIT_CONFIG=78

log() { printf '%s gateway-servicio: %s\n' "$(date '+%F %T')" "$*"; }

if ! command -v node >/dev/null 2>&1; then
  log "No se encuentra node en el PATH del servicio. Revisa la instalación (install-gateway-service.sh)."
  exit 1
fi
mayor="$(node -p 'process.versions.node.split(".")[0]')"
if (( mayor < 22 )); then
  log "Node $(node -v) es demasiado antiguo: se necesita la 22 o superior."
  exit 1
fi

TSX="$GW/node_modules/.bin/tsx"
if [[ ! -x "$TSX" ]]; then
  log "Faltan las dependencias del gateway ($TSX). Ejecuta de nuevo el instalador."
  exit 1
fi

if [[ ! -f "$DATA/gateway.json" ]]; then
  if [[ -z "${APP_URL:-}" ]]; then
    log "Gateway sin emparejar y sin APP_URL: no sé a qué app pedir el código de alta. Vuelve a ejecutar el instalador (install-gateway-service.sh) con apps/web/.env.local completo."
    exit "$EXIT_CONFIG"
  fi
  log "Gateway sin emparejar: arranca en modo alta. Mostrará un código en el journal; apruébalo en Canales ($APP_URL)."
fi

export GATEWAY_DATA_DIR="$DATA"
log "Arrancando el gateway (datos en $DATA)."
cd "$GW" || exit 1
exec "$TSX" src/index.ts
