// Report-only: violations show in the browser console, nothing is blocked. Once a few days of
// normal use log none, rename the header to Content-Security-Policy. 'unsafe-inline' scripts:
// Next's inline bootstrap; drop it only after moving to nonces.
const csp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "frame-src 'self' data: blob:", // PDF previews (data: until the upload is stored)
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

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
        { key: 'Content-Security-Policy', value: "frame-ancestors 'self'" },
        { key: 'Content-Security-Policy-Report-Only', value: csp },
        { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
      ],
    }];
  },
};

export default nextConfig;
