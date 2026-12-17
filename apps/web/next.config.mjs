import { fileURLToPath } from 'node:url';

const backend = new URL(process.env.CHRONOCASE_API_ORIGIN ?? 'http://127.0.0.1:4000');
const loopback = ['http:', 'https:'].includes(backend.protocol)
  && ['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname);
const hostedDemo = process.env.CHRONOCASE_HOSTED_DEMO === '1'
  && backend.protocol === 'https:' && !backend.port
  && /^[a-z0-9-]+\.(?:onrender\.com|up\.railway\.app)$/.test(backend.hostname);
if ((!loopback && !hostedDemo) || backend.username || backend.password || backend.pathname !== '/' || backend.search || backend.hash) {
  throw new Error('CHRONOCASE_API_ORIGIN must be loopback or an HTTPS Render or Railway origin with CHRONOCASE_HOSTED_DEMO=1');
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
  env: { NEXT_PUBLIC_CHRONOCASE_JUDGE_DEMO: hostedDemo ? '1' : '0' },
  async headers() { return [{ source: "/:path*", headers: securityHeaders }, { source: "/supplier/:path*", headers: [
    { key: "Cache-Control", value: "private, no-store" }, { key: "X-Robots-Tag", value: "noindex, nofollow" },
  ] }]; },
  transpilePackages: ['@chronocase/shared'],
  turbopack: { root: fileURLToPath(new URL('../..', import.meta.url)) },
  async rewrites() {
    return [{ source: '/api/:path*', destination: backend.origin + '/api/:path*' }];
  },
};
