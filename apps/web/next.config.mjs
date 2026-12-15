import { fileURLToPath } from 'node:url';

const backend = new URL(process.env.CHRONOCASE_API_ORIGIN ?? 'http://127.0.0.1:3001');
if (!['http:', 'https:'].includes(backend.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname)
    || backend.username || backend.password || backend.pathname !== '/' || backend.search || backend.hash) {
  throw new Error('CHRONOCASE_API_ORIGIN must be a loopback origin');
}
export default {
  transpilePackages: ['@chronocase/shared'],
  turbopack: { root: fileURLToPath(new URL('../..', import.meta.url)) },
  async rewrites() {
    return [{ source: '/api/:path*', destination: backend.origin + '/api/:path*' }];
  },
};
