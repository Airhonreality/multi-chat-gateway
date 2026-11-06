// Guarda compartida de los scripts de carga (k6).
// Por defecto solo acepta hosts locales. Un destino remoto exige LOAD_ALLOW_REMOTE=1, que solo
// debe usarse contra una instancia de pruebas con autorización escrita del titular.

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]', '::1'];

export function assertTarget(baseUrl) {
  let host;
  try {
    host = new URL(baseUrl).hostname;
  } catch (_) {
    throw new Error(`BASE_URL no es una URL válida: ${baseUrl}`);
  }
  const local = LOCAL_HOSTS.includes(host);
  if (!local && __ENV.LOAD_ALLOW_REMOTE !== '1') {
    throw new Error(
      `Destino remoto (${host}) bloqueado. Para ejecutarlo contra una instancia de pruebas con ` +
        'autorización, definir LOAD_ALLOW_REMOTE=1. Ver docs/runbooks/carga.md.',
    );
  }
  return baseUrl.replace(/\/+$/, '');
}
