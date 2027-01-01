// Pages get their script rule (with a one-time code per request) from middleware.js. This one is for API replies and the
// files people upload: nothing in them may run as a script, whatever type they claim to be.
const apiCsp = "script-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  serverExternalPackages: ['pg'],
  poweredByHeader: false,
  async headers() {
    return [{
      source: '/:path*',
      headers: [
        // Strict-Transport-Security is set by Caddy (deploy/setup.sh).
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        // SAMEORIGIN, not DENY: our own pages iframe same-origin PDF previews.
        { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
        { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
      ],
    }, { source: '/api/:path*', headers: [{ key: 'Content-Security-Policy', value: apiCsp }] }];
  },
};

export default nextConfig;
