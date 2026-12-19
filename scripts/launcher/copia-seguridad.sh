#!/usr/bin/env bash
# Copias de seguridad con comprobación. Uso: copia-seguridad.sh historial | base
#   historial  copia history.sqlite con sqlite3 .backup (segura con la app en marcha) y comprueba integridad.
#   base       copia .pglite-data y la abre en prueba (solo si la app está parada; si no, falla sin tocar nada).
# Destino: ~/.local/state/multichatgateway/copias/<AAAA-MM-DD>/ (se conservan las 14 últimas fechas). Registro en app.log.
set -uo pipefail
umask 077

export PATH="$HOME/.local/bin:$HOME/.local/share/pnpm:/usr/local/bin:$PATH"

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT="${MCG_ROOT:-$(cd -- "$SCRIPT_DIR/../.." && pwd)}"
GATEWAY_DATA="${MCG_GATEWAY_DATA_DIR:-$ROOT/apps/gateway-baileys/data}"
HIST="$GATEWAY_DATA/history.sqlite"
PGLITE_DIR="${MCG_DATA_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/multichatgateway/pglite}"
STATE_DIR="${MCG_STATE_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/multichatgateway}"
LOG_FILE="$STATE_DIR/app.log"
PID_FILE="$STATE_DIR/app.pid"
DEST_BASE="$STATE_DIR/copias"
APP_PORT="${MCG_APP_PORT:-50298}"
RETENCION=14
FECHA="$(date +%F)"
HORA="$(date +%H%M%S)"
DEST="$DEST_BASE/$FECHA"

# Cada línea lleva etiqueta de origen: [gateway] para history.sqlite, [app] para la base PGlite.
registrar() {
  mkdir -p "$STATE_DIR" 2>/dev/null
  printf '%s %s\n' "$(date '+%F %T')" "$*" >>"$LOG_FILE" 2>/dev/null || true
}
fallo() {
  printf 'ERROR: %s\n' "$2" >&2
  registrar "$1 copia.error $2"
  exit 1
}

# Integridad de una copia SQLite: solo lectura. Devuelve 0 si el resultado es exactamente "ok".
integridad_sqlite() {
  [[ "$(sqlite3 -readonly "$1" "PRAGMA integrity_check;" 2>/dev/null)" == "ok" ]]
}

# La app está viva si su PID file apunta a un grupo de procesos vivo o si responde en su puerto.
app_viva() {
  local pid
  pid="$(cat "$PID_FILE" 2>/dev/null)"
  if [[ -n "$pid" ]] && kill -0 -- "-$pid" 2>/dev/null; then return 0; fi
  curl -s -o /dev/null --max-time 3 "http://localhost:$APP_PORT/acceso"
}

retencion() {
  local d
  [[ -d "$DEST_BASE" ]] || return 0
  # Solo carpetas con forma de fecha AAAA-MM-DD; se borran las que quedan fuera de las 14 últimas.
  find "$DEST_BASE" -mindepth 1 -maxdepth 1 -type d -regextype posix-extended -regex '.*/[0-9]{4}-[0-9]{2}-[0-9]{2}' \
    | sort -r | tail -n +$((RETENCION + 1)) | while read -r d; do
      rm -rf -- "$d"
      registrar "[gateway] copia.retencion borrada=$(basename "$d")"
    done
}

modo_historial() {
  command -v sqlite3 >/dev/null 2>&1 || fallo "[gateway]" "sqlite3 no está instalado."
  [[ -f "$HIST" ]] || fallo "[gateway]" "no existe $HIST (nada que copiar)."
  mkdir -p "$DEST" || fallo "[gateway]" "no se puede crear $DEST."

  local tmp="$DEST/.historial-$HORA.tmp" salida="$DEST/historial-$HORA.sqlite" origen copia bytes
  origen="$(sqlite3 -readonly "$HIST" "SELECT COUNT(*) FROM history_queue;" 2>/dev/null)"
  if ! sqlite3 "$HIST" ".timeout 5000" ".backup '$tmp'" 2>/dev/null; then
    rm -f -- "$tmp"
    fallo "[gateway]" "sqlite3 .backup falló (¿base ocupada o dañada?). El original no se ha tocado."
  fi
  # La copia es nuestra: se pasa a modo de diario simple para que quede un único fichero, sin -wal ni -shm.
  sqlite3 "$tmp" "PRAGMA journal_mode = DELETE;" >/dev/null 2>&1
  if ! integridad_sqlite "$tmp"; then
    rm -f -- "$tmp" "$tmp-wal" "$tmp-shm"
    fallo "[gateway]" "la copia no pasa PRAGMA integrity_check; se descarta. El original no se ha tocado."
  fi
  copia="$(sqlite3 -readonly "$tmp" "SELECT COUNT(*) FROM history_queue;" 2>/dev/null)"
  rm -f -- "$tmp-wal" "$tmp-shm"
  mv -f -- "$tmp" "$salida"
  bytes="$(stat -c %s "$salida")"
  registrar "[gateway] copia.historial ok archivo=$salida bytes=$bytes integridad=ok history_queue_copia=$copia history_queue_origen_antes=$origen"
  printf 'Copia de historial OK: %s (%s bytes, history_queue=%s)\n' "$salida" "$bytes" "$copia"
  retencion
}

modo_base() {
  if app_viva; then
    fallo "[app]" "la app está en marcha; PGlite no admite copia en caliente. Para la app desde el lanzador (--stop) y vuelve a ejecutar."
  fi
  [[ -d "$PGLITE_DIR" ]] || fallo "[app]" "no existe la base $PGLITE_DIR."
  mkdir -p "$DEST" || fallo "[app]" "no se puede crear $DEST."

  local tmp="$DEST/.base-$HORA.tmp" salida="$DEST/base-$HORA"
  rm -rf -- "$tmp"
  cp -a -- "$PGLITE_DIR" "$tmp" || { rm -rf -- "$tmp"; fallo "[app]" "la copia de $PGLITE_DIR falló."; }
  local prueba
  if ! prueba="$(node "$SCRIPT_DIR/comprobar-pglite.mjs" "$ROOT/packages/db" "$tmp" 2>&1)"; then
    rm -rf -- "$tmp"
    fallo "[app]" "la copia no se abre en prueba: $prueba"
  fi
  mv -- "$tmp" "$salida"
  registrar "[app] copia.base ok archivo=$salida $prueba"
  printf 'Copia de base OK: %s (%s)\n' "$salida" "$prueba"
  retencion
}

case "${1:-}" in
  historial) modo_historial ;;
  base) modo_base ;;
  *) printf 'Uso: %s historial | base\n' "$(basename "$0")" >&2; exit 2 ;;
esac
