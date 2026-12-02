import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { assertCan, can } from "@/lib/auth/can";
import { addKeywords } from "@/lib/kw/store";
import { keywordIdeas, refreshVolumes } from "@/lib/search/demand";
import { keyQueries } from "@/lib/search/rivals";
import { needBiz, searchSession } from "../_lib";

const biz = z.enum(["polar", "homestory"]);
const lang = z.enum(["lv", "ru", "en"]);
const Body = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("refresh"), business: biz }),
  z.object({ mode: z.literal("ideas"), business: biz, lang, seeds: z.array(z.string().trim().min(2).max(80)).min(1).max(10) }),
  z.object({ mode: z.literal("add"), business: biz, lang, keywords: z.array(z.string().trim().min(2).max(120)).min(1).max(50) }),
]);

/**
 * POST /api/seo/search/demand — search demand (Keyword Planner, Bing optional):
 *   refresh  the numbers of the brand's key queries that are missing from the 30-day cache (daily caps; never fails on a source);
 *   ideas    up to 10 seed words → Planner ideas with their numbers (one call);
 *   add      chosen ideas → the brand's keyword core as «идея» (right `kw.write`; nothing goes to the ad cabinet).
 * Bids are money: a person without `ads.read` gets volumes only.
 */
export const POST = route(async (req: Request) => {
  const s = await searchSession();
  const b = await parseBody(req, Body);
  needBiz(s, b.business);
  const money = can(s, "ads.read", { business: b.business });
  const strip = <T extends { google: { lowBidMicros: number | null; highBidMicros: number | null } | null }>(v: T): T => (money || !v.google ? v : { ...v, google: { ...v.google, lowBidMicros: null, highBidMicros: null } });
  if (b.mode === "add") {
    assertCan(s, "kw.write", { business: b.business }, "Добавлять слова в ядро вам нельзя.");
    return json({ added: await addKeywords(b.business, b.keywords.map((text) => ({ lang: b.lang, text })), "planner", s.userId) });
  }
  if (b.mode === "ideas") {
    const r = await keywordIdeas(b.seeds, b.lang);
    return json({ ideas: r.ideas.map(strip), stopped: r.stopped, message: r.message, access: r.access, bing: r.bing });
  }
  const keys = await keyQueries(b.business);
  const r = await refreshVolumes(keys.map((k) => ({ keyword: k.keyword, lang: k.lang })));
  return json({ known: [...r.volumes.values()].filter((v) => v.google || v.googleNoData).length, total: keys.length, asked: r.asked, stopped: r.stopped, message: r.message, access: r.access });
});
