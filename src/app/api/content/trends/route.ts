import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { dSession, bizParam } from "../_d";
import { listCards, hideCard, seasonView, addCustomOccasion, listManual, addManual, removeManual, viralView, updateTrendSettings, fromTrend, nicheSuggest, competitorPosts } from "@/lib/content/d/trend-views";
import { addViralLinks, removeViral, refreshTrends, reasonText, SOURCE_LABEL, TREND_GEOS } from "@/lib/content/d/trends";
import { assertContent } from "@/lib/content/d/access";
import { STYLE_PRESETS, STYLE_PRESET_IDS } from "@/lib/content-core/carousel-style-presets";
import { getBrand } from "@/lib/posts";
import { bestPosts } from "@/lib/content/d/library";
import { getSetting } from "@/lib/settings";
import { youtubeQueriesOf } from "@/lib/content/d/trends-youtube";

/** GET /api/content/trends?business=&tab=general|niche|season|styles|video|manual */
export const GET = route(async (req: Request) => {
  const s = await dSession("content.trends");
  const q = new URL(req.url).searchParams;
  const business = bizParam(s, q.get("business"));
  const tab = q.get("tab") ?? "general";
  const brand = await getBrand(business);
  const settings = { geo: brand.trendGeo, keywords: brand.nicheKeywords, competitors: brand.competitors, youtubeQueries: await youtubeQueriesOf(business, brand.nicheKeywords ?? []), telegramChannels: ((brand.kitAssets as { telegramChannels?: string[] })?.telegramChannels) ?? [] };
  const sources = Object.fromEntries(Object.entries(await getSetting("content.trend_sources")).map(([k, v]) => [k, { ...v, label: SOURCE_LABEL[k] ?? k, reasonText: reasonText(v.reason) }]));
  const meta = { geos: Object.fromEntries(Object.entries(TREND_GEOS).map(([k, v]) => [k, v.label])) };
  switch (tab) {
    case "general": return json({ cards: await listCards(s, { business, level: "general", keywords: brand.nicheKeywords ?? [] }), settings, sources, meta });
    case "niche": return json({ cards: await listCards(s, { business, level: "niche" }), settings, sources, meta });
    case "season": return json({ items: await seasonView(s, business) });
    case "video": const v = await viralView(s, business); return json({ ...v, sources: v.sources.map((x) => ({ ...x, reasonText: reasonText(x.reason), label: SOURCE_LABEL[x.network] ?? x.network })), settings, meta });
    case "manual": return json({ items: await listManual(s, business) });
    case "styles": return json({ presets: STYLE_PRESET_IDS.filter((i) => i !== "auto").map((id) => ({ id, ...STYLE_PRESETS[id] })), best: await bestPosts(s, business, 6) });
  }
  return json({ error: "Неизвестная вкладка" }, 400);
});

const Biz = z.enum(["polar", "homestory"]);
const Ref = z.object({ type: z.enum(["card", "manual", "viral", "occasion"]), id: z.string().min(1).max(80) });
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("make"), ref: Ref, business: Biz, to: z.enum(["carousel", "video", "idea", "lab"]), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional() }),
  z.object({ action: z.literal("hide"), id: z.string().uuid() }),
  z.object({ action: z.literal("refresh"), business: Biz.optional() }),
  z.object({ action: z.literal("addOccasion"), business: Biz, title: z.string().max(120), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), note: z.string().max(280).optional() }),
  z.object({ action: z.literal("addManual"), business: Biz, title: z.string().max(160), url: z.string().max(500).optional(), note: z.string().max(400).optional(), network: z.string().max(20).optional() }),
  z.object({ action: z.literal("removeManual"), id: z.string().uuid() }),
  z.object({ action: z.literal("addLinks"), business: Biz.nullable().optional(), text: z.string().min(1).max(6000) }),
  z.object({ action: z.literal("removeVideo"), id: z.string().uuid() }),
  z.object({ action: z.literal("suggest"), business: Biz, words: z.array(z.string().max(40)).max(6).optional() }),
  z.object({ action: z.literal("rivals"), business: Biz }),
  z.object({ action: z.literal("settings"), business: Biz, geo: z.string().max(5).optional(), keywords: z.array(z.string().max(60)).max(20).optional(), competitors: z.array(z.string().max(60)).max(15).optional(), telegramChannels: z.array(z.string().max(80)).max(12).optional(), youtubeQueries: z.array(z.string().max(60)).max(10).optional() }),
]);

export const POST = route(async (req: Request) => {
  const s = await dSession("content.trends", true);
  const b = await parseBody(req, Body);
  switch (b.action) {
    case "make": return json(await fromTrend(s, b.ref, { action: b.to, business: b.business, date: b.date }));
    case "hide": await hideCard(s, b.id); return json({ ok: true });
    case "refresh": assertContent(s, "content.write", b.business ?? null); return json({ report: await refreshTrends({ force: true, businesses: b.business ? [b.business] : s.businesses }) });
    case "addOccasion": return json({ card: await addCustomOccasion(s, b.business, b) });
    case "addManual": return json({ item: await addManual(s, b.business, b) });
    case "removeManual": await removeManual(s, b.id); return json({ ok: true });
    case "addLinks": return json(await addViralLinks(s, b.business ?? null, b.text));
    case "removeVideo": await removeViral(s, b.id); return json({ ok: true });
    case "suggest": return json(await nicheSuggest(s, b.business, b.words));
    case "rivals": return json(await competitorPosts(s, b.business));
    case "settings": { const { action: _a, business, ...rest } = b; return json({ settings: await updateTrendSettings(s, business, rest) }); }
  }
});
