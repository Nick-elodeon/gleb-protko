/**
 * Strict nonce CSP for the public zone (SPEC §9.5, D-44). Edge-safe (no DB), used by `src/middleware.ts`.
 * Next.js reads the nonce from the request `content-security-policy` header and puts it on its own scripts, so the
 * page must render dynamically (the `(public)` layout reads `headers()`).
 */
export function newNonce(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Buffer.from(b).toString("base64");
}

export function publicCsp(nonce: string, dev = process.env.NODE_ENV === "development"): string {
  return [
    "default-src 'self'",
    // 'strict-dynamic': scripts loaded by a nonced script are trusted; host lists and 'unsafe-inline' are ignored by CSP3 browsers.
    `script-src 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src 'self'${dev ? " ws: wss:" : ""}`,
    "media-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** Headers of every public response (page, POST, 410, 429). */
export const PUBLIC_HEADERS: Record<string, string> = {
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Cache-Control": "no-store, max-age=0",
  "Permissions-Policy": "geolocation=(), microphone=(), payment=(), usb=()",
};
