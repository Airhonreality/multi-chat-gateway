/**
 * Comprobación de petición local para rutas de uso desde este equipo (sin sesión ni token).
 *
 * Un manejador de Next no ve la IP real del socket. Por eso se usan las cabeceras que Next
 * añade (x-forwarded-for, x-forwarded-host, x-forwarded-port...) y se exige que TODAS apunten
 * a loopback. Si alguna apunta a una IP o host que no es local, se rechaza. La barrera real es
 * que la app escucha solo en localhost (`next dev --hostname localhost`).
 */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

function sinPuerto(host: string): string {
  const h = host.trim().toLowerCase();
  if (h.startsWith("[")) return h.slice(0, h.indexOf("]") + 1);
  // Un host sin corchetes con más de un ":" es una IPv6 sin puerto (p. ej. "::1").
  if ((h.match(/:/g) ?? []).length > 1) return h;
  return h.split(":")[0] ?? "";
}

function listaEsLocal(valor: string): boolean {
  return valor
    .split(",")
    .map((v) => v.trim())
    .filter((v) => v !== "")
    .every((v) => LOOPBACK_HOSTS.has(sinPuerto(v)));
}

export function esPeticionLocal(headers: Headers): boolean {
  const host = (headers.get("host") ?? "").trim();
  if (host === "" || !LOOPBACK_HOSTS.has(sinPuerto(host))) return false;
  for (const nombre of ["x-forwarded-for", "x-real-ip", "x-forwarded-host"]) {
    const valor = headers.get(nombre);
    if (valor !== null && !listaEsLocal(valor)) return false;
  }
  return true;
}
