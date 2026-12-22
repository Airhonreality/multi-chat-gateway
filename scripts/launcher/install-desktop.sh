#!/usr/bin/env bash
# Instala o quita el acceso directo de MultiChat Gateway en el menú de aplicaciones y en el escritorio.
#
# Uso:
#   bash scripts/launcher/install-desktop.sh                           Instala el acceso principal (idempotente).
#   bash scripts/launcher/install-desktop.sh --desinstalar             Quita el acceso principal. No toca los datos.
#   bash scripts/launcher/install-desktop.sh --perfil DIR [--nombre "Texto"]
#                                                                      Instala un SEGUNDO acceso que arranca con un perfil
#                                                                      aparte (datos limpios en DIR). No cambia el principal.
#   bash scripts/launcher/install-desktop.sh --perfil DIR --desinstalar
#                                                                      Quita solo el acceso de ese perfil.
#
# Copia multichatgateway.desktop con la ruta absoluta de este repositorio. El acceso no abre terminal: los
# mensajes van al log y, si hay error, a un aviso de escritorio. El acceso de un perfil se llama
# multichatgateway-<nombre de la carpeta>.desktop, y antes de crearlo se valida con
# `multichatgateway.sh --perfil DIR --dry-run`: si el perfil no es válido, no se crea nada.
# Variable de prueba: MCG_INSTALL_PREFIX (carpeta base en lugar de $HOME).
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
LAUNCHER="$SCRIPT_DIR/multichatgateway.sh"
SRC="$SCRIPT_DIR/multichatgateway.desktop"
NOMBRE="multichatgateway.desktop"
NOMBRE_VISIBLE="MultiChat Gateway"
COMENTARIO=""
EXEC_ACCESO="$LAUNCHER"
PERFIL=""
NOMBRE_ACCESO=""
DESINSTALAR=0

uso_error() { printf 'ERROR: %s\n' "$*" >&2; exit 2; }
fallo() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

# ---------------------------------------------------------------- argumentos
while (( $# > 0 )); do
  case "$1" in
    --desinstalar) DESINSTALAR=1; shift ;;
    --perfil)
      (( $# >= 2 )) && [[ -n "$2" ]] || uso_error "--perfil necesita la carpeta del perfil."
      PERFIL="$2"; shift 2 ;;
    --perfil=*) PERFIL="${1#--perfil=}"; [[ -n "$PERFIL" ]] || uso_error "--perfil necesita la carpeta del perfil."; shift ;;
    --nombre)
      (( $# >= 2 )) && [[ -n "$2" ]] || uso_error "--nombre necesita un texto."
      NOMBRE_ACCESO="$2"; shift 2 ;;
    --nombre=*) NOMBRE_ACCESO="${1#--nombre=}"; shift ;;
    *) uso_error "Opción no reconocida: $1 (usa --perfil DIR, --nombre TEXTO o --desinstalar)" ;;
  esac
done

# Un texto que va dentro de una línea Exec= o Name= del acceso no puede llevar comillas, barras, $, comilla
# invertida, % ni saltos de línea.
texto_seguro() {
  [[ "$1" != *$'\n'* && "$1" != *'"'* && "$1" != *'\'* && "$1" != *'$'* && "$1" != *'`'* && "$1" != *'%'* ]]
}

if [[ -n "$PERFIL" ]]; then
  case "$PERFIL" in
    "~" | "~/"*) PERFIL="$HOME${PERFIL#\~}" ;;
  esac
  case "$PERFIL" in
    /*) ;;
    *) PERFIL="$PWD/$PERFIL" ;;
  esac
  PERFIL="$(realpath -m -- "$PERFIL")"
  BASE_PERFIL="$(basename -- "$PERFIL")"
  SLUG="$(printf '%s' "$BASE_PERFIL" | tr '[:upper:]' '[:lower:]' | sed -e 's/[^a-z0-9]\{1,\}/-/g' -e 's/^-//' -e 's/-$//')"
  [[ -n "$SLUG" ]] || fallo "No se puede dar nombre al acceso a partir de esa carpeta."
  NOMBRE="multichatgateway-$SLUG.desktop"
  NOMBRE_VISIBLE="${NOMBRE_ACCESO:-MultiChat Gateway (perfil $BASE_PERFIL)}"
  NOMBRE_ACCESO="$NOMBRE_VISIBLE"
elif [[ -n "$NOMBRE_ACCESO" ]]; then
  uso_error "--nombre solo se usa junto con --perfil."
fi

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

# ---------------------------------------------------------------- funciones
# Escribe el acceso en $1. Sin perfil, es el de siempre: solo cambian Exec= y Path=. Con perfil, también Name= y Comment=.
escribir_desktop() {
  local dest="$1"
  MCG_EXEC="$EXEC_ACCESO" MCG_PATH="$ROOT" MCG_NAME="$NOMBRE_ACCESO" MCG_COMMENT="$COMENTARIO" awk '
    /^Exec=/ { print "Exec=" ENVIRON["MCG_EXEC"]; next }
    /^Path=/ { print "Path=" ENVIRON["MCG_PATH"]; next }
    /^Name=/ && ENVIRON["MCG_NAME"] != "" { print "Name=" ENVIRON["MCG_NAME"]; next }
    /^Comment=/ && ENVIRON["MCG_COMMENT"] != "" { print "Comment=" ENVIRON["MCG_COMMENT"]; next }
    { print }
  ' "$SRC" >"$dest.tmp"
  mv -f "$dest.tmp" "$dest"
}

# Copia el .desktop apuntando al lanzador de este repositorio y lo deja ejecutable (y confiado si se puede).
instalar_en() {
  local dir="$1" dest="$1/$NOMBRE"
  mkdir -p "$dir"
  escribir_desktop "$dest"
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

# ---------------------------------------------------------------- flujo
if (( DESINSTALAR )); then
  echo "Quitando accesos directos:"
  quitar_de "$APPS_DIR"
  quitar_de "$DESK"
  refrescar_menu
  echo "Listo. Los datos de la app no se han tocado."
  exit 0
fi

chmod +x "$LAUNCHER"

if [[ -n "$PERFIL" ]]; then
  texto_seguro "$PERFIL" && texto_seguro "$LAUNCHER" && texto_seguro "$NOMBRE_ACCESO" \
    || fallo "La carpeta del perfil o el nombre del acceso tienen comillas, barras, \$, % o saltos de línea. Usa otra carpeta o nombre."
  # Validación previa: el lanzador mira las rutas del perfil y rechaza lo que tocaría el stack vivo. Nada se crea si falla.
  if ! salida="$("$LAUNCHER" --perfil "$PERFIL" --dry-run 2>&1)"; then
    printf '%s\n' "$salida"
    fallo "El perfil no es válido para un acceso directo (ver arriba). No se ha creado ningún acceso."
  fi
  EXEC_ACCESO="\"$LAUNCHER\" --perfil \"$PERFIL\""
  COMENTARIO="Arranca MultiChat Gateway con un perfil aparte (datos limpios). No usa los datos de la app de uso diario."
  echo "Acceso de perfil (el principal no se cambia): $NOMBRE_ACCESO"
fi

echo "Menú de aplicaciones:"
instalar_en "$APPS_DIR"
refrescar_menu

if [[ -d "$DESK" ]]; then
  echo "Escritorio ($DESK):"
  instalar_en "$DESK"
else
  echo "No hay carpeta de escritorio ($DESK): solo se instaló en el menú de aplicaciones."
fi

echo "Listo. Doble clic en '$NOMBRE_VISIBLE' para abrir la app."
echo "Si KDE pide confirmación la primera vez, elige 'Ejecutar' o 'Confiar'."
