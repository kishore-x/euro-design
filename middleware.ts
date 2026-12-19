/* ============================================================
   Vercel Routing Middleware — password gate for the API.
   The app shell (HTML/JS/CSS) is public and shows its own sign-in page.

   If QT_PASSWORD is set in the Vercel project, every /api request
   must carry HTTP Basic auth with that password. The sign-in page
   sends it with each call.

   If QT_PASSWORD is NOT set, the site is open (nothing to gate).

   Username is ignored — any username works, only the password is
   checked. Share one password with the pilot users.
   ============================================================ */

export const config = {
  // only the API is gated; the app shell is public
  matcher: '/api/:path*',
};

export default function middleware(request: Request): Response | undefined {
  const password = process.env.QT_PASSWORD;
  if (!password) return; // no gate configured -> allow through

  const header = request.headers.get('authorization') || '';
  if (header.startsWith('Basic ')) {
    try {
      const decoded = atob(header.slice(6));
      const pass = decoded.slice(decoded.indexOf(':') + 1);
      if (pass === password) return; // authorized -> continue
    } catch { /* fall through to 401 */ }
  }

  return new Response('Login required', {
    status: 401,
    headers: { 'WWW-Authenticate': 'Basic realm="Euro Desiigns", charset="UTF-8"' },
  });
}
