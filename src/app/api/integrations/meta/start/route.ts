import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { stepUpSatisfied, twoFactorEnabled } from "@/lib/auth/totp";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { route, panelUrl } from "@/lib/http";
import { authUrl, OAUTH_NONCE_COOKIE, oauthStatus, signState, type OAuthKind } from "@/lib/content/publish/oauth";

/** Start of the OAuth dialog of Meta / Threads: owner, step-up, feature flag, app keys. Otherwise back to the page with the reason. */
export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const url = new URL(req.url);
  const kind: OAuthKind = url.searchParams.get("kind") === "threads" ? "threads" : "meta";
  const business = url.searchParams.get("business") === "homestory" ? "homestory" : "polar";
  const back = (msg: string) => NextResponse.redirect(panelUrl(`/settings/integrations?error=${encodeURIComponent(msg)}`, req), 303);
  assertCan(s, "content.connect", { business }, "Подключения соцсетей меняет владелец.");
  if (!(await loadFeatureFlags())["content.queue"]) return back("Подключения ещё не включены владельцем.");
  const st = oauthStatus()[kind];
  if (!st.configured) return back(st.reason ?? "Приложение Meta не настроено.");
  // Critic P0-5: connecting Meta hands out ad/social tokens — 2FA must be on (fail-closed), then a fresh step-up.
  if (!(await twoFactorEnabled(s.userId))) return back("Включите 2FA в настройках (Настройки → Профиль → 2FA), затем повторите.");
  if (!(await stepUpSatisfied(s, { require2fa: true }))) return NextResponse.redirect(panelUrl(`/settings/step-up?next=${encodeURIComponent(url.pathname + url.search)}`, req), 303);
  const { state, nonce } = signState({ u: s.userId, b: business, k: kind });
  const res = NextResponse.redirect(authUrl(kind, state), 303);
  res.cookies.set(OAUTH_NONCE_COOKIE, nonce, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/api/integrations/meta", maxAge: 15 * 60 });
  return res;
});
