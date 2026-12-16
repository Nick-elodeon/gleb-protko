import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { stepUpSatisfied } from "@/lib/auth/totp";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { route, panelUrl } from "@/lib/http";
import { authUrl, OAUTH_NONCE_COOKIE, oauthStatus, signState, type OAuthKind } from "@/lib/content/publish/oauth";

/** Start of the OAuth dialog of Meta / Threads: owner, step-up, feature flag, app keys. Otherwise back to the page with the reason. */
export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const url = new URL(req.url);
  const k = url.searchParams.get("kind");
  const kind: OAuthKind = k === "threads" ? "threads" : k === "meta_inbox" ? "meta_inbox" : "meta";
  const business = url.searchParams.get("business") === "homestory" ? "homestory" : "polar";
  const back = (msg: string) => NextResponse.redirect(panelUrl(`${kind === "meta_inbox" ? "/settings/channels" : "/settings/integrations"}?error=${encodeURIComponent(msg)}`, req), 303);
  // «Каналы» (meta_inbox): pages and Instagram accounts for the inbox — owner only, no content flag needed
  if (kind === "meta_inbox") assertCan(s, "integration.manage", {}, "Каналы подключает владелец.");
  else {
    assertCan(s, "content.connect", { business }, "Подключения соцсетей меняет владелец.");
    if (!(await loadFeatureFlags())["content.queue"]) return back("Подключения ещё не включены владельцем.");
  }
  const st = oauthStatus()[kind];
  if (!st.configured) return back(st.reason ?? "Приложение Meta не настроено.");
  // Owner decision 2026-11-18: social connections do not require 2FA. With 2FA on, a fresh step-up is still asked.
  if (!(await stepUpSatisfied(s))) return NextResponse.redirect(panelUrl(`/settings/step-up?next=${encodeURIComponent(url.pathname + url.search)}`, req), 303);
  const { state, nonce } = signState({ u: s.userId, b: business, k: kind });
  const res = NextResponse.redirect(authUrl(kind, state), 303);
  res.cookies.set(OAUTH_NONCE_COOKIE, nonce, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/api/integrations/meta", maxAge: 15 * 60 });
  return res;
});
