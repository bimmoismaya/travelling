import createNextIntlPlugin from 'next-intl/plugin';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

// shortcut: tanpa CSP (Next menyisipkan skrip inline), pasang CSP bila sandbox dipublikasikan.
const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
];

export default withNextIntl({
  serverExternalPackages: ['argon2', 'pg'],
  headers: async () => [{ source: '/:path*', headers: securityHeaders }],
});
