#!/usr/bin/env bash
# Visor del QR de vinculación del gateway. Genera un PNG con el QR vigente, lo regenera cada
# pocos segundos (el QR de WhatsApp caduca) y lo muestra en una página local que se recarga sola.
# Se detiene solo al vincularse, o con --parar.
#
# Uso:
#   mostrar-qr.sh            Arranca el visor en segundo plano y abre la página en pantalla.
#   mostrar-qr.sh --estado   Indica si el visor corre y si el gateway ya está vinculado.
#   mostrar-qr.sh --parar    Detiene el visor y borra las imágenes.
#
# Seguridad: el token se lee de <datos>/qr-token y se pasa a curl por stdin (no aparece en la
# línea de comandos). Ni el token ni el contenido del QR se imprimen ni se registran. Las imágenes
# son 0600 dentro de una carpeta 0700 y se borran al parar y al vincular.
#
# Variables de entorno:
#   GATEWAY_DATA_DIR   Carpeta de datos del gateway (por defecto <repo>/apps/gateway-baileys/data).
#   GATEWAY_PORT       Puerto local del gateway (por defecto 8080).
#   MCG_QR_DIR         Carpeta de trabajo (por defecto ~/.cache/mcg-work/qr).
#   MCG_QR_INTERVALO   Segundos entre regeneraciones (por defecto 5).
set -euo pipefail

SELF="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
ROOT="$(cd "$(dirname "$SELF")/../../.." && pwd)"
DATOS="${GATEWAY_DATA_DIR:-$ROOT/apps/gateway-baileys/data}"
PUERTO="${GATEWAY_PORT:-8080}"
DIR="${MCG_QR_DIR:-$HOME/.cache/mcg-work/qr}"
INTERVALO="${MCG_QR_INTERVALO:-5}"
PIDFILE="$DIR/visor.pid"
PAGINA="$DIR/index.html"

# Al completar el emparejamiento Baileys guarda la identidad en creds.json (me.id). El campo registered
# no cambia en esta versión (D18 corregido, 2026-12-19).
vinculado() {
  shopt -s nullglob
  local f
  for f in "$DATOS"/sessions/*/creds.json; do
    if jq -e '(.me.id? | type) == "string"' "$f" >/dev/null 2>&1; then
      return 0
    fi
  done
  return 1
}

# Devuelve el QR vigente (cadena) o nada. El token viaja por stdin hacia curl.
pedir_qr() {
  local token respuesta
  token="$(cat "$DATOS/qr-token" 2>/dev/null)" || return 1
  respuesta="$(printf 'header = "Authorization: Bearer %s"\n' "$token" \
    | curl -s -m 5 -K - "http://127.0.0.1:$PUERTO/api/gateway/qr")" || return 1
  printf '%s' "$respuesta" | jq -r '.qr // empty' 2>/dev/null || return 1
}

# Genera el PNG del QR y actualiza la página. Conserva las dos últimas imágenes para que la
# página abierta nunca apunte a un fichero borrado.
generar() {
  local qr="$1" n tmp
  n="$(date +%s%N)"
  tmp="$DIR/.qr-$n.png"
  printf '%s' "$qr" | qrencode -o "$tmp" -s 8 -m 3 -l M
  chmod 600 "$tmp"
  mv -f "$tmp" "$DIR/qr-$n.png"
  printf '<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="%s">\n' "$INTERVALO" >"$DIR/.index.html"
  printf '<title>QR del gateway</title><body style="background:#fff;text-align:center;font-family:sans-serif">\n' >>"$DIR/.index.html"
  printf '<h2>Escanea con WhatsApp: Dispositivos vinculados</h2><img src="qr-%s.png" width="520"><p>Se actualiza solo.</p></body>\n' "$n" >>"$DIR/.index.html"
  chmod 600 "$DIR/.index.html"
  mv -f "$DIR/.index.html" "$PAGINA"
  local -a viejas
  mapfile -t viejas < <(find "$DIR" -maxdepth 1 -name 'qr-*.png' ! -name "qr-$n.png" | sort | head -n -1)
  if ((${#viejas[@]} > 0)); then rm -f -- "${viejas[@]}"; fi
}

borrar_imagenes() {
  rm -f -- "$DIR"/qr-*.png "$DIR"/.qr-*.png "$PAGINA" "$DIR"/.index.html 2>/dev/null || true
}

visor_vivo() {
  local pid
  [[ -f "$PIDFILE" ]] || return 1
  pid="$(cat "$PIDFILE" 2>/dev/null || true)"
  [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null
}

bucle() {
  echo "$$" >"$PIDFILE"
  trap 'borrar_imagenes; rm -f "$PIDFILE"; exit 0' TERM INT
  while :; do
    if vinculado; then
      echo "vinculado: se detiene el visor y se borran las imágenes"
      borrar_imagenes
      rm -f "$PIDFILE"
      exit 0
    fi
    local qr
    if qr="$(pedir_qr)" && [[ -n "$qr" ]]; then
      generar "$qr"
    fi
    sleep "$INTERVALO"
  done
}

arrancar() {
  mkdir -p "$DIR" && chmod 700 "$DIR"
  if visor_vivo; then
    echo "El visor ya está en marcha (pid $(cat "$PIDFILE")). Página: $PAGINA"
  else
    setsid -f bash "$SELF" --bucle >"$DIR/visor.log" 2>&1 </dev/null
    local i
    for i in $(seq 1 30); do
      [[ -f "$PAGINA" ]] && break
      sleep 1
    done
  fi
  if [[ -f "$PAGINA" ]]; then
    DISPLAY="${DISPLAY:-:0}" xdg-open "file://$PAGINA" >/dev/null 2>&1 || true
    echo "QR en pantalla (se regenera cada ${INTERVALO} s). Se cierra solo al vincular."
  else
    echo "Aún no hay QR: el gateway no lo ha emitido. El visor sigue esperando. Revisa $DIR/visor.log" >&2
  fi
}

parar() {
  if visor_vivo; then
    kill -TERM "$(cat "$PIDFILE")" 2>/dev/null || true
    sleep 1
  fi
  rm -f "$PIDFILE"
  borrar_imagenes
  echo "Visor detenido y QR borrado."
}

estado() {
  if visor_vivo; then echo "visor: en marcha"; else echo "visor: parado"; fi
  if vinculado; then echo "gateway: vinculado"; else echo "gateway: sin vincular"; fi
}

case "${1:-}" in
  "") arrancar ;;
  --bucle) bucle ;;
  --parar) parar ;;
  --estado) estado ;;
  *) echo "Opción no reconocida: $1 (usa --estado o --parar)" >&2; exit 2 ;;
esac
