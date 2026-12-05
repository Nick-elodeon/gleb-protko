import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { addTopicsFromIdeas, buildCalendar, calendarView, makeDraft, removeTopic, updateTopic } from "@/lib/search/calendar";
import { needBiz, searchSession } from "../_lib";

const biz = z.enum(["polar", "homestory"]);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("view"), business: biz }),
  z.object({ action: z.literal("build"), business: biz, ai: z.boolean().optional() }),
  z.object({ action: z.literal("add"), business: biz, items: z.array(z.object({ keyword: z.string().trim().min(2).max(120), lang: z.enum(["lv", "ru", "en"]), volume: z.number().int().min(0).max(100_000_000).nullable().optional() })).min(1).max(50) }),
  z.object({ action: z.literal("update"), business: biz, id: z.string().min(3).max(160), status: z.enum(["idea", "in_work", "done"]).optional(), date: date.nullable().optional(), title: z.string().max(160).optional() }),
  z.object({ action: z.literal("remove"), business: biz, id: z.string().min(3).max(160) }),
  z.object({ action: z.literal("draft"), business: biz, id: z.string().min(3).max(160) }),
]);

/**
 * POST /api/seo/search/calendar — the SEO topic plan of one business (one business per request, right `content.write` for changes):
 *   view   the plan (topics follow their content ideas);
 *   build  the next batch of topics from the keyword core, demand and positions (AI only writes titles; works without it);
 *   add    topics from «Подобрать запросы» ideas;
 *   update status / day / title of a topic;   remove   a topic;
 *   draft  «Сделать черновик»: a content idea (source seo) for the plan and draft flow. Nothing is published.
 */
export const POST = route(async (req: Request) => {
  const s = await searchSession();
  const b = await parseBody(req, Body);
  needBiz(s, b.business);
  switch (b.action) {
    case "view": return json(await calendarView(s, b.business));
    case "build": return json({ result: await buildCalendar(s, b.business, { ai: b.ai }), view: await calendarView(s, b.business) });
    case "add": return json({ ...(await addTopicsFromIdeas(s, b.business, b.items.map((i) => ({ ...i, volume: i.volume ?? null })))), view: await calendarView(s, b.business) });
    case "update": return json({ topic: await updateTopic(s, b.business, b.id, { status: b.status, date: b.date, title: b.title }) });
    case "remove": await removeTopic(s, b.business, b.id); return json({ ok: true });
    case "draft": return json(await makeDraft(s, b.business, b.id));
  }
});
