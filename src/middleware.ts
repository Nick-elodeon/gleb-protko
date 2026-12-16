import { NextResponse, type NextRequest } from "next/server";
import { jwtVerify } from "jose";
import { isLinkToken, isPublicPath, PUBLIC_PREFIX, type PublicPrefix } from "./lib/links/token";
import { publicCsp, newNonce, PUBLIC_HEADERS } from "./lib/links/csp";
import { goneResponse, messageHtml, tooManyResponse } from "./lib/links/gone";

/** Unknown / dead token GETs per ip-hash (review-wave4): 60 in 10 minutes, then 429. */
const GONE_RATE = { max: 60, windowMs: 10 * 60_000 };

const PUBLIC = [/^\/(privacy|terms|data-deletion)\/?$/, /^\/login/, /^\/invite\/[A-Za-z0-9_-]+$/, /^\/api\/invite\/[A-Za-z0-9_-]+$/, /^\/api\/t\/hit$/, /^\/api\/ads\/google\/ingest$/, /^\/api\/auth\/login/, /^\/api\/telegram\/webhook/, /^\/api\/files\//, /^\/api\/assistant\/tools\//, /^\/api\/health/, /^\/api\/webhooks\//, /^\/api\/integrations\/meta\/(data-deletion|deauthorize)$/, /^\/_next\//, /^\/favicon/, /^\/api\/t\/(intent|lead)$/, /^\/gp-track\.js$/, /^\/sw\.js$/, /^\/manifest\.webmanifest$/, /^\/icons\/[a-z0-9-]+\.png$/, /^\/montage-sandbox\/[a-z0-9.-]+\.(html|js)$/];

/**
 * Two zones.
 * - Public client pages and POSTs (`/q /o /measure /f /w /book /p`, wave 4): no session; strict nonce CSP, no-referrer,
 *   noindex, no-store; a GET with a token is checked here (unknown / foreign / expired / revoked → the same 410), so the
 *   page itself only renders valid links. Paths with tokens are never logged here.
 * - Everything else: the panel, behind the session cookie (unchanged).
 */
export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (isPublicPath(pathname)) return publicZone(req);
  if (PUBLIC.some((r) => r.test(pathname))) return NextResponse.next();
  const token = req.cookies.get("psa_session")?.value;
  let ok = false;
  const secret = process.env.AUTH_SECRET ?? (process.env.NODE_ENV === "production" ? "" : "dev-secret-change-me-please-32chars");
  // Fail closed in production if the secret is missing or still the public dev default.
  const secretOk = secret.length >= 32 && !(process.env.NODE_ENV === "production" && secret.startsWith("dev-secret"));
  if (token && secretOk) {
    try {
      await jwtVerify(token, new TextEncoder().encode(secret));
      ok = true;
    } catch { /* expired */ }
  }
  if (ok) return NextResponse.next();
  if (pathname.startsWith("/api/")) return NextResponse.json({ error: "Нужно войти" }, { status: 401 });
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  // Вход вернёт туда же, вместе с query: `/decisions?open=<id>` из Telegram откроет нужную карточку.
  url.search = "";
  url.searchParams.set("next", safeNext(pathname, req.nextUrl.search));
  return NextResponse.redirect(url);
}

/**
 * Куда вернуть после входа: `pathname + search`, но только свой адрес. «//host» и «/\host» браузер читает как чужой сайт
 * (open redirect), поэтому всё, что не начинается с одинарного «/», превращается в «/».
 */
export function safeNext(pathname: string, search = ""): string {
  const next = `${pathname}${search}`;
  return /^\/(?![/\\])/.test(next) ? next : "/";
}

/** Legacy quote link `/q/<22-char quotes.token>`: rewritten to `/q-legacy/<token>` (4A); that route handler sets its own headers (inline print button). */
const legacyQuote = (prefix: string, token: string | undefined) => prefix === "q" && !!token && !isLinkToken(token);

export async function publicZone(req: NextRequest): Promise<Response> {
  const [, prefix, token] = req.nextUrl.pathname.split("/");
  if (legacyQuote(prefix, token)) return NextResponse.rewrite(new URL(`/q-legacy/${token}`, req.url));
  const isGet = req.method === "GET" || req.method === "HEAD";
  if (isGet && token) {
    try {
      // Guessing tokens: failures only are counted per ip-hash (a 32-byte token cannot be guessed, but every miss is a DB
      // lookup); over the limit every token GET from that address gets the same 429 for a while, valid or not.
      const { hitRate, peekRate, ipHash } = await import("./lib/links/rate-limit");
      const key = `pub:gone:${ipHash(req)}`;
      const lim = await peekRate(key, GONE_RATE);
      if (!lim.ok) return tooManyResponse(lim.retryAfterSec);
      let ok = false;
      if (isLinkToken(token)) {
        const { resolveLink } = await import("./lib/links/service");
        ok = (await resolveLink(token, { purpose: PUBLIC_PREFIX[prefix as PublicPrefix] })).ok;
      }
      if (!ok) {
        await hitRate(key, GONE_RATE);
        return goneResponse();
      }
    } catch {
      return new Response(messageHtml("Сервис временно недоступен", "Попробуйте открыть ссылку через минуту."), {
        status: 503, headers: { ...PUBLIC_HEADERS, "Content-Type": "text/html; charset=utf-8", "Retry-After": "60" },
      });
    }
  }
  const nonce = newNonce();
  const csp = publicCsp(nonce);
  const headers = new Headers(req.headers);
  // Next.js takes the nonce from the request CSP header and adds it to its own <script> tags.
  headers.set("x-nonce", nonce);
  headers.set("content-security-policy", csp);
  const res = NextResponse.next({ request: { headers } });
  res.headers.set("Content-Security-Policy", csp);
  for (const [k, v] of Object.entries(PUBLIC_HEADERS)) res.headers.set(k, v);
  return res;
}

// `/api/video/…` (every route checks the session and the flag itself, tests/video-editor.test.ts): the Node middleware broke
// bodies over ~64 KB at random («Response body object should not be disturbed or locked» → 500): Claude stills, montage versions, audio.
// File uploads (`/api/import/bitrix/file` — a Bitrix file up to 50 МБ; `/api/pool/upload` chunks of the pool upload; `/api/entities/:type/:id/attachments`, up to 25 МБ / video 500 МБ) bypass the middleware: Next buffers a
// request body for middleware and cuts it at 10 MB, so bigger files arrived empty («Файл не получен»). The route handler
// checks the session itself (requireSession → 401).
// Node.js runtime (Next 15.5): the public gate reads `client_links` from Postgres.
export const config = { runtime: "nodejs", matcher: ["/((?!_next/static|_next/image|api/entities/[^/]+/[^/]+/attachments|api/video/|api/pool/upload|api/import/bitrix$|api/import/bitrix/file$|api/content/brand/logo$|api/suppliers/snapshot$).*)"] };
