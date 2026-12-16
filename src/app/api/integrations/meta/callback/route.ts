import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, panelUrl } from "@/lib/http";
import { completeOAuth, OAUTH_NONCE_COOKIE, verifyState } from "@/lib/content/publish/oauth";

/** Return from Meta: the state (signed, bound to this person and this browser) is checked before the code is used. */
export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const url = new URL(req.url);
  let page = "/settings/integrations";
  const back = (q: string) => {
    const r = NextResponse.redirect(panelUrl(`${page}?${q}`, req), 303);
    r.cookies.set(OAUTH_NONCE_COOKIE, "", { path: "/api/integrations/meta", maxAge: 0 });
    return r;
  };
  const nonce = req.headers.get("cookie")?.split(/;\s*/).find((c) => c.startsWith(`${OAUTH_NONCE_COOKIE}=`))?.slice(OAUTH_NONCE_COOKIE.length + 1);
  const st = verifyState(url.searchParams.get("state") ?? "", nonce);
  if (!st || st.u !== s.userId) return back(`error=${encodeURIComponent("Ссылка подключения устарела или чужая: начните заново.")}`);
  if (st.k === "meta_inbox") { page = "/settings/channels"; assertCan(s, "integration.manage", {}); }
  else assertCan(s, "content.connect", { business: st.b });
  if (url.searchParams.get("error")) return back(`error=${encodeURIComponent("Доступ не выдан: подключение отменено.")}`);
  const code = url.searchParams.get("code");
  if (!code) return back(`error=${encodeURIComponent("Meta не вернула код подключения.")}`);
  try {
    const r = await completeOAuth(st.k, code, st);
    return back(`staged=${r.staged.length}`);
  } catch (e) {
    return back(`error=${encodeURIComponent(e instanceof Error ? e.message : "Не удалось подключить")}`);
  }
});
