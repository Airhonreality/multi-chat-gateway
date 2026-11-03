/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  transpilePackages: ["@agency/mock", "@agency/core", "@agency/contracts"],
  experimental: {},
};

export default nextConfig;
