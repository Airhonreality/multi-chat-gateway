/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  transpilePackages: ["@agency/mock", "@agency/core", "@agency/contracts", "@agency/db"],
  // PGlite (base local del lanzador) carga su WASM con fs.readFile(URL): empaquetado en el bundle de
  // servidor de Next, falla al abrir la base en las páginas. Como paquete externo lo carga Node.
  serverExternalPackages: ["@electric-sql/pglite"],
  experimental: {},
  // Las pruebas E2E levantan un servidor por escenario en puertos distintos. Cada uno necesita
  // su propio directorio de compilación (Next bloquea un segundo `next dev` sobre el mismo).
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  // No revelar el framework (X-Powered-By: Next.js) y no permitir que la app se embeba en otro sitio
  // (clickjacking). frame-ancestors solo restringe el encuadre; no afecta a scripts ni estilos.
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
        ],
      },
    ];
  },
};

export default nextConfig;
