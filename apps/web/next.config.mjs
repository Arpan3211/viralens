/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // The shared package ships TypeScript source, so Next compiles it like app code.
  transpilePackages: ['@marginalia/shared'],
  eslint: { ignoreDuringBuilds: true },
  // The floating dev badge covers the sidebar footer in screenshots and demos.
  devIndicators: false,
  async rewrites() {
    // Optional same-origin path for the API. The browser talks to the API
    // directly by default (NEXT_PUBLIC_API_URL) because SSE survives that
    // better than a dev proxy; this rewrite exists for single-origin deploys.
    const target = process.env.API_INTERNAL_URL ?? 'http://localhost:3001';
    return [{ source: '/api/:path*', destination: `${target}/api/:path*` }];
  },
};

export default nextConfig;
