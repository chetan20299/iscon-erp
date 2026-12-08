// Runs before every request (not static files):
//  1. Request id: kept from x-request-id or made here; sent back and used by lib/log.ts.
//  2. Content-Security-Policy with a fresh nonce for pages (Next.js adds the nonce to its own scripts;
//     the root layout makes every page dynamic so each render gets it). Other headers: next.config.ts.
//  3. Fast pre-check: visitors without a session cookie go to /login. Only a convenience; real
//     authorization happens on the server in every page, action and route.
import { NextResponse, type NextRequest } from 'next/server';

const PUBLIC = ['/login', '/register', '/offline', '/api/v1/health', '/api/cron', '/api/v1/sales', '/api/v1/billing/webhooks']; // cron, POS and payment webhooks check their own secret / key / signature

function csp(nonce: string, dev = process.env.NODE_ENV === 'development') {
  return [
    "default-src 'self'",
    // Only scripts carrying this request's nonce, plus what they load ('strict-dynamic'). React needs eval only in dev.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'", // style="" attributes (React inline styles) cannot carry a nonce
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "worker-src 'self'", // PWA service worker
    "manifest-src 'self'",
    "frame-src 'self'", // in-app previews of documents and print pages
    "object-src 'self'", // PDF previews
    "frame-ancestors 'self'",
    "base-uri 'self'",
    "form-action 'self' https://*.razorpay.com https://rzp.io", // plan checkout redirects to Razorpay's hosted page
  ].join('; ');
}

export function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;
  const reqId = /^[\w-]{8,64}$/.test(req.headers.get('x-request-id') ?? '') ? req.headers.get('x-request-id')! : crypto.randomUUID();
  const reqHeaders = new Headers(req.headers);
  reqHeaders.set('x-request-id', reqId);

  let res: NextResponse;
  const isPublic = PUBLIC.some((p) => path === p || path.startsWith(p + '/'));
  // Server actions pass through: requireTenant answers them with a redirect the client can follow (/login?expired=1);
  // a plain 307 here would break the action call instead of sending the user to log in.
  if (!isPublic && !req.cookies.has('erp_session') && !req.headers.has('next-action')) {
    res = path.startsWith('/api/') ? NextResponse.json({ error: 'unauthenticated' }, { status: 401 }) : NextResponse.redirect(new URL('/login', req.url));
  } else if (path.startsWith('/api/')) {
    res = NextResponse.next({ request: { headers: reqHeaders } });
  } else {
    const nonce = btoa(crypto.randomUUID());
    const policy = csp(nonce);
    reqHeaders.set('Content-Security-Policy', policy); // Next.js reads the nonce from here while rendering
    res = NextResponse.next({ request: { headers: reqHeaders } });
    res.headers.set('Content-Security-Policy', policy);
  }
  res.headers.set('x-request-id', reqId);
  return res;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|icons/|brand/|manifest.webmanifest|sw.js|favicon.ico).*)'],
};
