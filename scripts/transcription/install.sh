#!/usr/bin/env bash
# Instala el motor de transcripción de forma reproducible en scripts/transcription/.venv.
# Pasos: 1) uv sync con uv.lock (Python 3.11) 2) parche de libctranslate2 (pila no ejecutable)
#        3) comprobación de arranque del CLI de whisperx.
# No toca ~/.local/share/uv/tools ni nada fuera de este directorio.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"

if ! command -v uv >/dev/null 2>&1; then
  echo "install.sh: falta uv (https://docs.astral.sh/uv/). Instálalo y vuelve a ejecutar." >&2
  exit 1
fi

echo "[1/3] Sincronizando entorno desde uv.lock (torch CPU, whisperx 3.4.5)..."
uv sync --locked --python 3.11

VENV="$DIR/.venv"
SITE="$(ls -d "$VENV"/lib/python3.11/site-packages)"

echo "[2/3] Aplicando parche a libctranslate2 (quitar PF_X de PT_GNU_STACK)..."
"$VENV/bin/python" -I "$DIR/parche_ctranslate2.py" "$SITE/ctranslate2.libs"

echo "[3/3] Comprobando arranque de whisperx y ctranslate2..."
"$VENV/bin/whisperx" --help >/dev/null
"$VENV/bin/python" -I -c "import ctranslate2, whisperx; print('ctranslate2', ctranslate2.__version__, '| whisperx OK')"

echo "Listo: motor en $VENV/bin/python (CLI: $DIR/whisperx_transcriber_cli.py)"
