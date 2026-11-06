/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  transpilePackages: ["@agency/mock", "@agency/core", "@agency/contracts", "@agency/db"],
  experimental: {},
  // Las pruebas E2E levantan un servidor por escenario en puertos distintos. Cada uno necesita
  // su propio directorio de compilación (Next bloquea un segundo `next dev` sobre el mismo).
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
};

export default nextConfig;
