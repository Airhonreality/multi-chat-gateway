#!/usr/bin/env bash
# Instala el acceso directo de MultiChat Gateway en el menú de aplicaciones y en el escritorio.
# Uso: bash scripts/launcher/install-desktop.sh
# Copia multichatgateway.desktop con la ruta absoluta de este repositorio, lo marca ejecutable y,
# si hay gio (GNOME/KDE), lo marca como confiado para que doble clic lo ejecute sin preguntar.
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
LAUNCHER="$SCRIPT_DIR/multichatgateway.sh"
SRC="$SCRIPT_DIR/multichatgateway.desktop"
APPS_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"

DESK="$(xdg-user-dir DESKTOP 2>/dev/null || true)"
if [[ -z "$DESK" || "$DESK" == "$HOME" ]]; then DESK="$HOME/Desktop"; fi

chmod +x "$LAUNCHER"

# Copia el .desktop apuntando al lanzador de este repositorio y lo deja ejecutable (y confiado si se puede).
instalar_en() {
  local dir="$1" dest="$1/multichatgateway.desktop"
  mkdir -p "$dir"
  sed -e "s|^Exec=.*|Exec=$LAUNCHER|" -e "s|^Path=.*|Path=$ROOT|" "$SRC" >"$dest"
  chmod 755 "$dest"
  if command -v gio >/dev/null 2>&1; then
    if gio set "$dest" metadata::trusted true 2>/dev/null; then
      echo "  marcado como confiado (gio)"
    else
      echo "  gio no admite marcarlo como confiado en este sistema de ficheros: la primera vez el escritorio puede pedir permiso."
    fi
  fi
  echo "  instalado: $dest"
}

echo "Menú de aplicaciones:"
instalar_en "$APPS_DIR"
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$APPS_DIR" 2>/dev/null || true

if [[ -d "$DESK" ]]; then
  echo "Escritorio ($DESK):"
  instalar_en "$DESK"
else
  echo "No hay carpeta de escritorio ($DESK): solo se instaló en el menú de aplicaciones."
fi

echo "Listo. Doble clic en 'MultiChat Gateway' para arrancar la app."
echo "Si KDE pide confirmación la primera vez, elige 'Ejecutar' o 'Confiar'."
