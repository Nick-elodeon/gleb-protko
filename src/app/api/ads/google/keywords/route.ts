import { z } from "zod";
import { eq } from "drizzle-orm";
import { route, json, parseBody } from "@/lib/http";
import { HttpError } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { enqueue, Q } from "@/lib/queue";
import { hitRate, RateLimited } from "@/lib/links/rate-limit";
import { addKeywords, loadStarterCore, setKeywordStatus, setNegativeListStatus } from "@/lib/kw/store";
import { addLandingPage, removeLandingPage } from "@/lib/kw/lang-check";
import { fetchIdeas, ideasForReader } from "@/lib/kw/planner";
import { accessOf } from "@/lib/ads/meta-view";
import { googleSession, need } from "../_lib";

const Biz = z.enum(["polar", "homestory"]);
const Lang = z.enum(["lv", "ru", "en"]);
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("load_core"), business: Biz }),
  z.object({ action: z.literal("add"), business: Biz, items: z.array(z.object({ lang: Lang, text: z.string().trim().min(2).max(120), cluster: z.string().max(80).optional(), intent: z.enum(["hot", "warm", "info", "brand", "competitor_brand", "negative"]).optional() })).min(1).max(50), source: z.enum(["manual", "planner", "search_term", "suggest"]).default("manual") }),
  z.object({ action: z.literal("status"), id: z.string().uuid(), status: z.enum(["idea", "active", "paused", "negative", "rejected"]), note: z.string().max(300).optional() }),
  z.object({ action: z.literal("neg_list"), id: z.string().uuid(), status: z.enum(["proposed", "in_account", "rejected"]) }),
  z.object({ action: z.literal("landing_add"), business: Biz, lang: Lang, url: z.string().min(8).max(300) }),
  z.object({ action: z.literal("landing_remove"), id: z.string().uuid(), business: Biz }),
  z.object({ action: z.literal("ideas"), business: Biz, lang: Lang, seeds: z.array(z.string().trim().min(2).max(80)).max(10).default([]), url: z.string().max(300).regex(/^https?:\/\/[^\s]+$/i, "Адрес сайта: http(s)://…").optional() }),
  z.object({ action: z.literal("planner_run") }),
]);

/**
 * Keyword module actions (M2-4). Nothing here writes to a Google Ads cabinet: ideas and statuses live in `kw_*`; negative lists stay
 * «предложено» until the owner puts them in the account himself (M3 adds the button). SMM (`kw.write`) may add ideas, not change statuses.
 */
export const POST = route(async (req: Request) => {
  const s = await googleSession("ads.keywords");
  const b = await parseBody(req, Body);
  if (b.action === "planner_run") {
    if (s.role !== "owner" && s.role !== "manager") throw new HttpError(403, "Обновить объёмы может владелец или менеджер.");
    const r = await hitRate(`kw-planner:${s.userId}`, { max: 2, windowMs: 60 * 60_000 });
    if (!r.ok) throw new RateLimited(r.retryAfterSec);
    await enqueue(Q.kwPlannerMonthly, {}, { singletonKey: "kw-planner:manual" });
    return json({ ok: true, queued: true });
  }
  if (b.action === "status" || b.action === "neg_list") {
    const table = b.action === "status" ? schema.kwKeywords : schema.kwNegativeLists;
    const [row] = await db().select({ business: table.business }).from(table).where(eq(table.id, b.id));
    if (!row) throw new HttpError(404, "Запись не найдена.");
    need(s, "ads.propose", row.business, "Менять статусы могут владелец и менеджер этого бизнеса.");
    const ok = b.action === "status" ? await setKeywordStatus(b.id, b.status, b.note) : await setNegativeListStatus(b.id, b.status);
    return json({ ok });
  }
  const business = b.business;
  if (b.action === "add") { need(s, "kw.write", business, "Добавлять идеи могут владелец, менеджер и SMM этого бизнеса."); return json({ ok: true, added: await addKeywords(business, b.items, b.source, s.userId) }); }
  // only the chosen business: a manager of one business does not load the other's core (M2 review)
  if (b.action === "load_core") { need(s, "ads.propose", business, "Загрузить ядро могут владелец и менеджер этого бизнеса."); return json({ ok: true, ...(await loadStarterCore(s.userId, business)) }); }
  if (b.action === "landing_add") { need(s, "ads.propose", business, "Менять страницы могут владелец и менеджер."); const r = await addLandingPage(business, b.lang, b.url); if (!r.ok) throw new HttpError(422, r.error ?? "Неверный адрес."); return json({ ok: true }); }
  // the page must belong to the business the right was checked for (an id of the other business is «not found», M2 review)
  if (b.action === "landing_remove") { need(s, "ads.propose", business, "Менять страницы могут владелец и менеджер."); if (!(await removeLandingPage(b.id, business))) throw new HttpError(404, "Страница не найдена."); return json({ ok: true }); }
  need(s, "kw.write", business, "Идеи Keyword Planner видят владелец, менеджер и SMM этого бизнеса.");
  const r = await hitRate(`kw-ideas:${s.userId}`, { max: 10, windowMs: 10 * 60_000 });
  if (!r.ok) throw new RateLimited(r.retryAfterSec);
  const res = await fetchIdeas(business, { lang: b.lang, seeds: b.seeds, url: b.url });
  if (!res.ok) throw new HttpError(422, res.error ?? "Keyword Planner недоступен.");
  // top-of-page bids are money: SMM without finance access gets volumes only (M1 rule «SMM без денег»)
  return json({ ok: true, ideas: ideasForReader(res.ideas, accessOf(s).money) });
});
