import { NextResponse, type NextRequest } from "next/server";
import { jwtVerify } from "jose";

const PUBLIC = [/^\/login/, /^\/api\/auth\/login/, /^\/api\/telegram\/webhook/, /^\/api\/files\//, /^\/api\/assistant\/tools\//, /^\/api\/health/, /^\/q\//, /^\/api\/webhooks\//, /^\/_next\//, /^\/favicon/];

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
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
  url.searchParams.set("next", pathname);
  return NextResponse.redirect(url);
}

// File uploads (`/api/entities/:type/:id/attachments`, up to 25 МБ / video 500 МБ) bypass the middleware: Next buffers a
// request body for middleware and cuts it at 10 MB, so bigger files arrived empty («Файл не получен»). The route handler
// checks the session itself (requireSession → 401).
export const config = { matcher: ["/((?!_next/static|_next/image|api/entities/[^/]+/[^/]+/attachments).*)"] };
