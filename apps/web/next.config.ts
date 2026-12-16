import path from 'node:path';
import type { NextConfig } from 'next';

const gatewayUrl = process.env.GATEWAY_URL ?? 'http://localhost:4000';

const config: NextConfig = {
  output: process.env.NEXT_OUTPUT === 'standalone' ? 'standalone' : undefined,
  outputFileTracingRoot: path.resolve(__dirname, '../..'),
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${gatewayUrl}/:path*` }];
  },
};

export default config;
