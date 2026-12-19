#!/usr/bin/env bash
# MultiChat Gateway: gestión local de cuentas. Solo funciona desde la terminal de este equipo.
#
#   cuentas.sh listar              Lista organizaciones y cuentas de la base local, con sus membresías.
#                                  Marca duplicados por nombre de organización o por correo. No muestra hashes.
#   cuentas.sh contrasena <email>  Fija una nueva contraseña a una cuenta. La pide por terminal (oculta, doble
#                                  confirmación, mínimo 12 caracteres). Exige la app parada. Antes de escribir
#                                  copia la base a <ruta>.antes-de-contrasena-<fecha> (copia, no borrado).
#   cuentas.sh ayuda               Muestra esta ayuda.
#
# El hash es el mismo que usa la app (better-auth/crypto, scrypt). Ver apps/web/src/app/setup/deps.ts.
# Variables de prueba (no hacen falta en uso normal): MCG_DATA_DIR, MCG_STATE_DIR, MCG_APP_PORT, MCG_ROOT.
# Nunca imprime hashes, contraseñas ni claves. Tampoco escribe en el log de la app.

set -uo pipefail
umask 077

export PATH="$HOME/.local/bin:$HOME/.local/share/pnpm:/usr/local/bin:$PATH"

APP_PORT="${MCG_APP_PORT:-50298}"
APP_URL="http://localhost:${APP_PORT}"

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT="${MCG_ROOT:-$(cd -- "$SCRIPT_DIR/../.." && pwd)}"
DATA_DIR="${MCG_DATA_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/multichatgateway/pglite}"
DATA_DIR="${DATA_DIR%/}"
STATE_DIR="${MCG_STATE_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/multichatgateway}"
PID_FILE="$STATE_DIR/app.pid"
GATEWAY_PID_FILE="$STATE_DIR/gateway.pid"
MIN_CONTRASENA=12
MAX_CONTRASENA=256

# ---------------------------------------------------------------- mensajes
info() { printf '%s\n' "$*"; }
error() { printf 'ERROR: %s\n' "$*" >&2; }

ayuda() {
  cat <<'AYUDA'
Uso: cuentas.sh <orden>

  listar               Lista organizaciones y cuentas, con sus membresías. Marca duplicados.
  contrasena <email>   Fija una nueva contraseña a esa cuenta (pedida por terminal, oculta).
                       Requiere la app parada. Antes copia la base a <ruta>.antes-de-contrasena-<fecha>.
  ayuda                Muestra esta ayuda.

Para usarlo, para la app (multichatgateway.sh --stop) y ejecuta el comando desde la terminal de este equipo.
AYUDA
}

# ---------------------------------------------------------------- comprobaciones
# Base presente. Sin ella, PGlite crearía una base vacía en esa ruta: no se abre.
comprobar_base() {
  if [[ ! -f "$DATA_DIR/PG_VERSION" ]]; then
    error "No encuentro la base local en: $DATA_DIR. Revisa MCG_DATA_DIR o arranca la app una vez."
    return 1
  fi
}

# La app y el gateway no deben tener la base abierta mientras se lee o escribe (PGlite es de un solo proceso).
servidor_vivo() {
  [[ -f "$PID_FILE" ]] || return 1
  local pid
  pid="$(cat "$PID_FILE" 2>/dev/null)"
  [[ -n "$pid" ]] && { kill -0 -- "-$pid" 2>/dev/null || kill -0 "$pid" 2>/dev/null; }
}

gateway_vivo() {
  [[ -f "$GATEWAY_PID_FILE" ]] || return 1
  local pid
  pid="$(cat "$GATEWAY_PID_FILE" 2>/dev/null)"
  [[ -n "$pid" ]] && { kill -0 -- "-$pid" 2>/dev/null || kill -0 "$pid" 2>/dev/null; }
}

app_responde() { curl -s -o /dev/null --max-time 4 "$APP_URL/acceso"; }

app_parada() {
  if servidor_vivo || app_responde || gateway_vivo; then
    error "La app o el gateway están en marcha. Párala primero (multichatgateway.sh --stop) y vuelve a ejecutar. No se ha tocado nada."
    return 1
  fi
}

# Ejecuta la parte Node (lee o escribe la base con PGlite y el hash de la app). Los datos sensibles
# (la contraseña) llegan solo por stdin; el correo y la ruta por variables de entorno.
ejecutar_node() {
  (cd "$ROOT" && MCG_ROOT="$ROOT" MCG_DB_DIR="$DATA_DIR" MCG_OPERACION="$1" MCG_EMAIL="${2:-}" node -e "$JS")
}

# ---------------------------------------------------------------- código Node
JS=$(cat <<'JS_FIN'
const path = require('node:path');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const { pathToFileURL } = require('node:url');
const { randomUUID } = require('node:crypto');

const ROOT = process.env.MCG_ROOT;
const DATA = process.env.MCG_DB_DIR;
const OP = process.env.MCG_OPERACION;
const EMAIL = (process.env.MCG_EMAIL || '').trim().toLowerCase();
const requerirDesde = (p) => createRequire(path.join(ROOT, p));

const fecha = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
const corto = (id) => String(id).slice(0, 8);
const normaNombre = (s) => String(s).trim().replace(/\s+/g, ' ').toLowerCase();

async function abrirBase() {
  // La entrada principal del paquete es dist/index.cjs; la versión ESM vive junto a ella (dist/index.js).
  const entrada = requerirDesde('packages/db/package.json').resolve('@electric-sql/pglite');
  const esm = path.join(path.dirname(entrada), 'index.js');
  const { PGlite } = await import(pathToFileURL(esm).href);
  return new PGlite(DATA);
}

// Mismo módulo que usa la app (apps/web/src/app/setup/deps.ts): hashPassword / verifyPassword de better-auth.
async function cargarHash() {
  const ruta = requerirDesde('apps/web/package.json').resolve('better-auth/crypto');
  return import(pathToFileURL(ruta).href);
}

async function listar(pg) {
  const orgs = (await pg.query('SELECT id::text AS id, name, created_at FROM organizations ORDER BY created_at, name')).rows;
  const cuentas = (await pg.query(`
    SELECT u.id, u.name, u.email, u.created_at,
           EXISTS (SELECT 1 FROM account a WHERE a.user_id = u.id AND a.provider_id = 'credential' AND a.password IS NOT NULL) AS tiene_clave
    FROM "user" u ORDER BY u.created_at, u.email`)).rows;
  const mems = (await pg.query(`
    SELECT m.user_id::text AS user_id, m.organization_id::text AS organization_id, o.name AS org_name,
           m.role::text AS role, m.status::text AS status
    FROM memberships m JOIN organizations o ON o.id = m.organization_id ORDER BY o.name`)).rows;

  const porNombre = {};
  for (const o of orgs) porNombre[normaNombre(o.name)] = (porNombre[normaNombre(o.name)] || 0) + 1;
  const porCorreo = {};
  for (const u of cuentas) porCorreo[u.email.toLowerCase()] = (porCorreo[u.email.toLowerCase()] || 0) + 1;

  console.log(`ORGANIZACIONES (${orgs.length})`);
  for (const o of orgs) {
    const dup = porNombre[normaNombre(o.name)] > 1 ? '   << DUPLICADA por nombre' : '';
    console.log(`  ${corto(o.id)}  "${o.name}"  creada ${fecha(o.created_at)}${dup}`);
  }
  console.log(`CUENTAS (${cuentas.length})`);
  for (const u of cuentas) {
    const dup = porCorreo[u.email.toLowerCase()] > 1 ? '   << DUPLICADO por correo' : '';
    console.log(`  ${u.email}  (${u.name})  creada ${fecha(u.created_at)}  contraseña: ${u.tiene_clave ? 'sí' : 'no'}${dup}`);
    const suyas = mems.filter((m) => m.user_id === u.id);
    if (suyas.length === 0) console.log('      sin membresía: no entra a ninguna organización');
    for (const m of suyas) {
      console.log(`      -> "${m.org_name}" (${corto(m.organization_id)})  rol ${m.role}, estado ${m.status}`);
    }
  }
}

// Busca la cuenta por correo (sin distinguir mayúsculas). Ambigua = error, no se elige una al azar.
async function buscarCuenta(pg) {
  if (!EMAIL) throw new Error('Falta el correo.');
  const r = await pg.query('SELECT id, name, email FROM "user" WHERE lower(email) = $1', [EMAIL]);
  if (r.rows.length === 0) return null;
  if (r.rows.length > 1) throw new Error('Hay más de una cuenta con ese correo (distinto uso de mayúsculas). No se toca nada.');
  return r.rows[0];
}

async function escribirContrasena(pg) {
  const password = fs.readFileSync(0, 'utf8');
  if (password.length < 12 || password.length > 256) throw new Error('Longitud de contraseña fuera de rango.');
  const cuenta = await buscarCuenta(pg);
  if (!cuenta) throw new Error('No existe la cuenta.');
  const { hashPassword, verifyPassword } = await cargarHash();
  const hash = await hashPassword(password);

  let sesiones = 0;
  await pg.transaction(async (tx) => {
    const upd = await tx.query(
      "UPDATE account SET password = $1, updated_at = now() WHERE user_id = $2 AND provider_id = 'credential'",
      [hash, cuenta.id],
    );
    if (upd.affectedRows === 0) {
      // Cuenta sin credencial: se crea igual que hace la app al crear el propietario.
      await tx.query(
        "INSERT INTO account (id, account_id, provider_id, user_id, password) VALUES ($1, $2, 'credential', $2, $3)",
        [randomUUID(), cuenta.id, hash],
      );
    }
    // Lo que hace la app al restablecer una contraseña (people-repo.ts): la cuenta ya no exige cambio
    // temporal (la fija el titular) y se cierran las sesiones abiertas con la clave anterior.
    await tx.query('UPDATE "user" SET must_change_password = false, updated_at = now() WHERE id = $1', [cuenta.id]);
    const del = await tx.query('DELETE FROM session WHERE user_id = $1', [cuenta.id]);
    sesiones = del.affectedRows ?? 0;
  });

  // Verificación: leer el hash guardado y comprobarlo con la contraseña recién escrita.
  const guardado = (await pg.query(
    "SELECT password FROM account WHERE user_id = $1 AND provider_id = 'credential'", [cuenta.id])).rows[0];
  const ok = Boolean(guardado && guardado.password) && (await verifyPassword({ hash: guardado.password, password }));
  console.log(`Cuenta: ${cuenta.email}`);
  console.log(`Sesiones cerradas: ${sesiones}`);
  console.log(`Verificación del hash guardado: ${ok ? 'OK' : 'FALLÓ'}`);
  if (!ok) process.exitCode = 5;
}

(async () => {
  if (!['listar', 'existe', 'escribir'].includes(OP)) throw new Error(`Operación desconocida: ${OP}`);
  const pg = await abrirBase();
  try {
    if (OP === 'listar') await listar(pg);
    else if (OP === 'existe') {
      const c = await buscarCuenta(pg);
      if (!c) { console.log('NO_EXISTE'); process.exitCode = 4; }
      else console.log(`EXISTE ${c.email} (${c.name})`);
    } else await escribirContrasena(pg);
  } finally {
    await pg.close();
  }
})().catch((e) => {
  console.error(`ERROR: ${e.message}`);
  process.exitCode = process.exitCode || 1;
});
JS_FIN
)

# ---------------------------------------------------------------- órdenes
listar() {
  comprobar_base || return 1
  app_parada || return 1
  ejecutar_node listar
}

contrasena() {
  local email="${1:-}" pw1 pw2 copia
  if [[ -z "$email" || "$email" != *@* ]]; then
    error "Indica el correo de la cuenta. Uso: cuentas.sh contrasena <email>"
    return 2
  fi
  if [[ ! -t 0 ]]; then
    error "Ejecútalo desde la terminal del equipo: la contraseña se pide en pantalla, sin mostrarse."
    return 2
  fi
  comprobar_base || return 1
  app_parada || return 1

  # Primero se comprueba que la cuenta existe, antes de pedir nada.
  local salida rc
  salida="$(ejecutar_node existe "$email")"; rc=$?
  if [[ $rc -eq 4 ]]; then
    error "No hay ninguna cuenta con ese correo. Usa 'cuentas.sh listar' para ver las que existen."
    return 1
  elif [[ $rc -ne 0 ]]; then
    error "No se pudo leer la base. Detalle en la salida anterior."
    return 1
  fi
  info "$salida"

  read -r -s -p "Nueva contraseña (mínimo $MIN_CONTRASENA caracteres): " pw1; echo
  read -r -s -p "Repite la nueva contraseña: " pw2; echo
  if [[ "$pw1" != "$pw2" ]]; then
    error "Las contraseñas no coinciden. No se ha tocado nada."
    unset pw1 pw2; return 1
  fi
  if (( ${#pw1} < MIN_CONTRASENA )); then
    error "La contraseña tiene menos de $MIN_CONTRASENA caracteres. No se ha tocado nada."
    unset pw1 pw2; return 1
  fi
  if (( ${#pw1} > MAX_CONTRASENA )); then
    error "La contraseña supera $MAX_CONTRASENA caracteres. No se ha tocado nada."
    unset pw1 pw2; return 1
  fi

  # Copia de seguridad antes de la primera escritura. Es una copia: la base original no se borra.
  copia="$DATA_DIR.antes-de-contrasena-$(date +%Y%m%d-%H%M%S)"
  if [[ -e "$copia" ]]; then
    error "Ya existe $copia. Espera un segundo y vuelve a ejecutar. No se ha tocado nada."
    unset pw1 pw2; return 1
  fi
  if ! cp -a -- "$DATA_DIR" "$copia"; then
    error "No se pudo copiar la base a $copia. No se ha escrito nada."
    unset pw1 pw2; return 1
  fi
  info "Copia de seguridad: $copia"

  if ! printf '%s' "$pw1" | ejecutar_node escribir "$email"; then
    unset pw1 pw2
    error "La escritura falló. La base original sigue como estaba (la transacción no se aplicó). Copia: $copia"
    return 1
  fi
  unset pw1 pw2
  info "Contraseña cambiada. Ya puedes entrar con la nueva en la app (multichatgateway.sh)."
}

# ---------------------------------------------------------------- entrada
case "${1:-ayuda}" in
  listar) listar ;;
  contrasena) shift; contrasena "$@" ;;
  ayuda | -h | --help) ayuda ;;
  *) error "Orden desconocida: $1"; ayuda; exit 2 ;;
esac
