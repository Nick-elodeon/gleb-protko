import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json } from "@/lib/http";
import { instagramPath, authOf, TokenUnreadable } from "@/lib/content/publish/connections";
import { getConnection as legacyConnection, type IgConn } from "@/lib/instagram";
import { getMetaAudio, searchMetaAudio } from "@/lib/content/publish/meta-audio";

const Q = z.object({
  business: z.enum(["polar", "homestory"]),
  type: z.enum(["music", "original_sound"]).default("music"),
  q: z.string().max(100).default(""),
  id: z.string().regex(/^\d{1,30}$/u).optional(),
});

/** The Instagram connection of the business as an API client (Facebook Login = the Audio API works). The token never leaves the server. */
async function connFor(business: "polar" | "homestory"): Promise<IgConn> {
  const path = await instagramPath(business);
  if (path.kind === "connection") {
    try { const a = authOf(path.connection); return { igUserId: a.externalId, token: a.token, mode: a.mode === "instagram" ? "instagram" : "facebook" }; }
    catch (e) { throw new HttpError(409, e instanceof TokenUnreadable ? e.message : "Токен Instagram нельзя прочитать: подключите аккаунт заново."); }
  }
  if (path.kind === "legacy") {
    const c = await legacyConnection();
    if (c) return c;
  }
  throw new HttpError(409, "Instagram этого бизнеса не подключён: каталог звуков Meta недоступен. Подключите аккаунт в «Настройки» → «Подключено».");
}

/**
 * GET ?business=&type=music|original_sound&q=… — the Meta catalog for the Reels picker (no `q` = trending);
 * `&id=<audio id>` — one sound with a fresh preview link. Right: content.write on the business.
 * Errors come as readable Russian text with `code` (`audio_permission` = «Нет доступа к библиотеке звуков Meta»).
 */
export const GET = route(async (req: Request) => {
  const s = await requireSession("staff");
  const sp = new URL(req.url).searchParams;
  const q = Q.parse({ business: sp.get("business"), type: sp.get("type") ?? undefined, q: sp.get("q") ?? undefined, id: sp.get("id") ?? undefined });
  assertCan(s, "content.write", { business: q.business }, "Нет права выбирать музыку для постов этого бизнеса.");
  const conn = await connFor(q.business);
  if (q.id) return json({ item: await getMetaAudio(conn, q.id) });
  const items = await searchMetaAudio(conn, { type: q.type, query: q.q });
  return json({ items, trending: !q.q.trim(), type: q.type });
});
