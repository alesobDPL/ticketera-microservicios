import path from 'node:path';
import type { NextConfig } from 'next';

const gatewayUrl = process.env.GATEWAY_URL ?? 'http://localhost:4000';

const config: NextConfig = {
  output: 'standalone',
  outputFileTracingRoot: path.resolve(__dirname, '../..'),
  async rewrites() {
    return [{ source: '/api/events', destination: `${gatewayUrl}/events` }];
  },
};

export default config;
