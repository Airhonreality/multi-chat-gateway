#!/usr/bin/env bash
# Fuente única de las rutas de datos del lanzador. La usan multichatgateway.sh (app y gateway), instalar.sh
# (desinstalación con --borrar-datos) e install-gateway-service.sh (carpeta de datos del gateway en la unidad).
# Así lo que se muestra, lo que arranca y lo que se borra son las mismas carpetas.
#
# Solo define funciones: cargarlo no cambia nada. Uso:
#   source "$SCRIPT_DIR/rutas.sh"
#   fijar_rutas_datos "$ROOT" "$PERFIL"        # PERFIL vacío = uso diario
# Quedan fijadas: DATA_DIR, STATE_DIR, RUN_DIR, GATEWAY_DATA_DIR, CAPTURE_DIR, CAPTURE_COLD_DIR y WEB_ENV.
#
# Variables MCG_* (pruebas y configuraciones avanzadas): sin perfil, cada una sustituye a su valor por defecto si está
# definida y no vacía. Con perfil se ignoran: todo cuelga de la carpeta del perfil.

# Ruta real (sin enlaces simbólicos), aunque la carpeta todavía no exista.
ruta_real() { realpath -m -- "$1" 2>/dev/null || printf '%s\n' "$1"; }

# Ruta absoluta y normalizada a partir de lo que escribió el usuario (admite ~ y rutas relativas).
ruta_absoluta() {
  local r="$1"
  case "$r" in
    "~") r="$HOME" ;;
    "~/"*) r="$HOME/${r#"~/"}" ;;
  esac
  case "$r" in
    /*) ;;
    *) r="$PWD/$r" ;;
  esac
  ruta_real "$r"
}

# Sí si las dos rutas absolutas (ya reales) son la misma, o una está dentro de la otra.
solapan() {
  [[ "$1" == "$2" || "$1" == "$2"/* || "$2" == "$1"/* ]]
}

# Repositorio del stack de uso diario: el repositorio principal del que cuelga la copia del lanzador situada en $1
# (su carpeta común de git). Un git worktree apunta al mismo repositorio principal. Vacío si no está en git.
repo_vivo_de() {
  local comun
  comun="$(git -C "$1" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)"
  [[ -n "$comun" ]] && ruta_real "$(dirname -- "$comun")"
  return 0
}

# Fija las rutas de datos de la raíz $1 y del perfil $2 (vacío = uso diario). Ver la cabecera del fichero.
fijar_rutas_datos() {
  local raiz="$1" perfil="${2:-}"
  if [[ -n "$perfil" ]]; then
    DATA_DIR="$perfil/pglite"
    STATE_DIR="$perfil/state"
    RUN_DIR="$perfil/run"
    GATEWAY_DATA_DIR="$perfil/gateway-data"
    CAPTURE_DIR="$perfil/captures"
    CAPTURE_COLD_DIR="$perfil/captures-cold"
    WEB_ENV="$perfil/secretos.env"
  else
    DATA_DIR="${MCG_DATA_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/multichatgateway/pglite}"
    STATE_DIR="${MCG_STATE_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/multichatgateway}"
    RUN_DIR="${MCG_RUN_DIR:-$HOME/.cache/mcg-run}"
    GATEWAY_DATA_DIR="${MCG_GATEWAY_DATA_DIR:-$raiz/apps/gateway-baileys/data}"
    CAPTURE_DIR="${MCG_CAPTURE_DIR:-$HOME/.local/share/multi_chat_gateway/captures}"
    CAPTURE_COLD_DIR="${MCG_CAPTURE_COLD_DIR:-$HOME/.cache/mcg-backups/captures}"
    WEB_ENV="$raiz/apps/web/.env.local"
  fi
}

# Rutas del stack de uso diario que un perfil no puede tocar, ya resueltas: las de la configuración sin perfil y,
# si la copia del lanzador está en un repositorio git, también los datos y el .env.local de ese repositorio.
rutas_vivas() {
  local raiz="$1" dir="$2" repo ruta
  local DATA_DIR STATE_DIR RUN_DIR GATEWAY_DATA_DIR CAPTURE_DIR CAPTURE_COLD_DIR WEB_ENV
  fijar_rutas_datos "$raiz" ""
  for ruta in "$DATA_DIR" "$STATE_DIR" "$RUN_DIR" "$CAPTURE_DIR" "$CAPTURE_COLD_DIR" "$GATEWAY_DATA_DIR" "$WEB_ENV"; do
    ruta_real "$ruta"
  done
  repo="$(repo_vivo_de "$dir")"
  if [[ -n "$repo" ]]; then
    printf '%s\n' "$repo/apps/gateway-baileys/data" "$repo/apps/web/.env.local"
  fi
  return 0
}

# Motivos (una línea por cada uno) por los que el perfil $3 tocaría el stack de uso diario. Salida vacía = seguro.
# Es la misma regla para arrancar un perfil (multichatgateway.sh) y para desinstalarlo (instalar.sh).
# $1 raíz del código, $2 carpeta de los scripts del lanzador.
motivos_perfil_vivo() {
  local raiz="$1" dir="$2" perfil="$3" d real_d v
  local DATA_DIR STATE_DIR RUN_DIR GATEWAY_DATA_DIR CAPTURE_DIR CAPTURE_COLD_DIR WEB_ENV
  local -a vivas=() derivadas=()
  case "$perfil" in
    / | "$HOME")
      echo "El perfil no puede ser la raíz del disco ni tu carpeta personal."
      return 0
      ;;
  esac
  fijar_rutas_datos "$raiz" "$perfil"
  mapfile -t vivas < <(rutas_vivas "$raiz" "$dir")
  derivadas=("$perfil" "$DATA_DIR" "$STATE_DIR" "$RUN_DIR" "$GATEWAY_DATA_DIR" "$CAPTURE_DIR" "$CAPTURE_COLD_DIR" "$WEB_ENV")
  for d in "${derivadas[@]}"; do
    real_d="$(ruta_real "$d")"
    for v in "${vivas[@]}"; do
      if solapan "$real_d" "$v"; then
        echo "La carpeta del perfil ($real_d) se solapa con una ruta del stack vivo ($v)."
        break
      fi
    done
  done
  return 0
}
