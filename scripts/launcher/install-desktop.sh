#!/usr/bin/env bash
# Instala o quita el acceso directo de MultiChat Gateway en el menú de aplicaciones y en el escritorio.
#
# Uso:
#   bash scripts/launcher/install-desktop.sh               Instala (idempotente).
#   bash scripts/launcher/install-desktop.sh --desinstalar Quita los accesos directos. No toca los datos.
#
# Copia multichatgateway.desktop con la ruta absoluta de este repositorio. El acceso no abre terminal: los
# mensajes van al log y, si hay error, a un aviso de escritorio.
# Variable de prueba: MCG_INSTALL_PREFIX (carpeta base en lugar de $HOME).
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
LAUNCHER="$SCRIPT_DIR/multichatgateway.sh"
SRC="$SCRIPT_DIR/multichatgateway.desktop"
NOMBRE="multichatgateway.desktop"

if [[ -n "${MCG_INSTALL_PREFIX:-}" ]]; then
  BASE="$MCG_INSTALL_PREFIX"
  APPS_DIR="$BASE/.local/share/applications"
  DESK="$BASE/Desktop"
else
  BASE="$HOME"
  APPS_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
  DESK="$(xdg-user-dir DESKTOP 2>/dev/null || true)"
  if [[ -z "$DESK" || "$DESK" == "$HOME" ]]; then DESK="$HOME/Desktop"; fi
fi

# Copia el .desktop apuntando al lanzador de este repositorio y lo deja ejecutable (y confiado si se puede).
instalar_en() {
  local dir="$1" dest="$1/$NOMBRE"
  mkdir -p "$dir"
  sed -e "s|^Exec=.*|Exec=$LAUNCHER|" -e "s|^Path=.*|Path=$ROOT|" "$SRC" >"$dest.tmp"
  mv -f "$dest.tmp" "$dest"
  chmod 755 "$dest"
  if command -v gio >/dev/null 2>&1 && [[ -z "${MCG_INSTALL_PREFIX:-}" ]]; then
    if gio set "$dest" metadata::trusted true 2>/dev/null; then
      echo "  marcado como confiado (gio)"
    else
      echo "  gio no admite marcarlo como confiado en este sistema de ficheros: la primera vez el escritorio puede pedir permiso."
    fi
  fi
  echo "  instalado: $dest"
}

quitar_de() {
  local dest="$1/$NOMBRE"
  if [[ -f "$dest" ]]; then
    rm -f "$dest"
    echo "  quitado: $dest"
  fi
}

refrescar_menu() {
  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$APPS_DIR" 2>/dev/null || true
}

if [[ "${1:-}" == "--desinstalar" ]]; then
  echo "Quitando accesos directos:"
  quitar_de "$APPS_DIR"
  quitar_de "$DESK"
  refrescar_menu
  echo "Listo. Los datos de la app no se han tocado."
  exit 0
fi

chmod +x "$LAUNCHER"

echo "Menú de aplicaciones:"
instalar_en "$APPS_DIR"
refrescar_menu

if [[ -d "$DESK" ]]; then
  echo "Escritorio ($DESK):"
  instalar_en "$DESK"
else
  echo "No hay carpeta de escritorio ($DESK): solo se instaló en el menú de aplicaciones."
fi

echo "Listo. Doble clic en 'MultiChat Gateway' para abrir la app."
echo "Si KDE pide confirmación la primera vez, elige 'Ejecutar' o 'Confiar'."
