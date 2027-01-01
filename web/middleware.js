import { NextResponse } from 'next/server';

/* Script protection for every page: only scripts carrying this request's one-time code (nonce) run, so a script someone
 * manages to slip into the page does not. Next.js puts the nonce on its own scripts; app/layout.jsx puts it on the theme one.
 * API replies and uploaded files get their own, stricter rule in next.config.mjs. */
export function middleware(req) {
  const nonce = btoa(crypto.randomUUID()), dev = process.env.NODE_ENV !== 'production';
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}'${dev ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "img-src 'self' data: blob:",
    `connect-src 'self'${dev ? ' ws:' : ''}`,
    "frame-src 'self' data: blob:", // PDF previews (data: until the upload is stored)
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join('; ');
  const headers = new Headers(req.headers);
  headers.set('x-nonce', nonce);
  headers.set('Content-Security-Policy', csp); // where Next.js reads the nonce from
  const res = NextResponse.next({ request: { headers } });
  res.headers.set('Content-Security-Policy', csp);
  return res;
}

export const config = { matcher: ['/((?!api/|_next/|.*\\.(?:webp|png|jpg|ico|svg|txt)$).*)'] };
