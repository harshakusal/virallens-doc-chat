import type { NextConfig } from 'next';

const API_URL = process.env.API_URL ?? 'http://localhost:4000';

const nextConfig: NextConfig = {
  // The browser only ever talks to this origin; /api is proxied to the Express
  // backend, so the session cookie stays first-party and no CORS is needed.
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${API_URL}/api/:path*` }];
  },
  compress: false, // let SSE answer streams flush token by token
  poweredByHeader: false,
};

export default nextConfig;
