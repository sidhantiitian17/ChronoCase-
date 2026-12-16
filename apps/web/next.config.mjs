import { fileURLToPath } from 'node:url';

const backend = new URL(process.env.CHRONOCASE_API_ORIGIN ?? 'http://127.0.0.1:4000');
if (!['http:', 'https:'].includes(backend.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname)
    || backend.username || backend.password || backend.pathname !== '/' || backend.search || backend.hash) {
  throw new Error('CHRONOCASE_API_ORIGIN must be a loopback origin');
}
const staticHydration = process.env.NODE_ENV === 'development'
  ? "script-src 'self' 'unsafe-inline' 'unsafe-eval'" : "script-src 'self' 'unsafe-inline'";
const securityHeaders = [
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'no-referrer' },
  { key: 'Content-Security-Policy', value: [
    "default-src 'self'", "base-uri 'self'", "frame-ancestors 'none'", "object-src 'none'",
    "form-action 'self'", staticHydration, "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
  ].join('; ') },
];

export default {
  // gzip buffered live events through the Next rewrite. Compress other traffic at the edge, not here.
  compress: false,
  async headers() { return [{ source: "/:path*", headers: securityHeaders }, { source: "/supplier/:path*", headers: [
    { key: "Cache-Control", value: "private, no-store" }, { key: "X-Robots-Tag", value: "noindex, nofollow" },
  ] }]; },
  transpilePackages: ['@chronocase/shared'],
  turbopack: { root: fileURLToPath(new URL('../..', import.meta.url)) },
  async rewrites() {
    return [{ source: '/api/:path*', destination: backend.origin + '/api/:path*' }];
  },
};
