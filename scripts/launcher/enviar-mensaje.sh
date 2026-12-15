#!/usr/bin/env bash
# Envía un mensaje de WhatsApp desde este equipo por la misma ruta que la bandeja (outbox de la app).
# Sin token ni lista de destinos: POST a http://localhost:50298/api/local/enviar, la app solo atiende peticiones locales (403 si no).
# Decisión del usuario (2026-12-15): local basta; el comando no envía si no recibe exactamente dos argumentos.
# Uso: enviar-mensaje.sh "<conversationId o jid>" "<texto>"   (MCG_DRY_RUN=1 muestra el JSON sin enviar)
set -uo pipefail
umask 077

if [[ $# -ne 2 ]]; then
  echo "Uso: $(basename "$0") \"<conversationId o jid>\" \"<texto>\"" >&2
  exit 2
fi

DESTINO="$1"
TEXTO="$2"
if [[ -z "$DESTINO" || -z "$TEXTO" ]]; then
  echo "El destino y el texto no pueden estar vacíos." >&2
  exit 2
fi

APP_PORT="${MCG_APP_PORT:-50298}"
URL="http://localhost:${APP_PORT}/api/local/enviar"

# Un jid de WhatsApp lleva "@"; cualquier otro valor se trata como conversationId.
if [[ "$DESTINO" == *@* ]]; then CAMPO="jid"; else CAMPO="conversationId"; fi

# El JSON se construye con python3 (escapado correcto del texto); el texto nunca pasa por la shell como código.
CUERPO="$(python3 -I -c 'import json,sys; print(json.dumps({sys.argv[1]: sys.argv[2], "text": sys.argv[3]}, ensure_ascii=False))' "$CAMPO" "$DESTINO" "$TEXTO")" || exit 1

if [[ "${MCG_DRY_RUN:-0}" == "1" ]]; then
  echo "$CUERPO"
  exit 0
fi

RESPUESTA="$(printf '%s' "$CUERPO" | curl -sS --max-time 60 -X POST -H 'Content-Type: application/json' --data-binary @- -w '\n%{http_code}' "$URL")" || {
  echo "No se pudo contactar con la app en localhost:${APP_PORT}. ¿Está en marcha?" >&2
  exit 1
}
CODIGO="${RESPUESTA##*$'\n'}"
echo "${RESPUESTA%$'\n'*}"
if [[ "$CODIGO" != 2* ]]; then
  echo "La app respondió HTTP ${CODIGO}." >&2
  exit 1
fi
