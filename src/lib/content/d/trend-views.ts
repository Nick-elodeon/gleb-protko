/**
 * Reads and actions of the «Тренды» tab: cards by level, the season, the owner's manual trends and dates, viral videos, brand trend
 * settings, and «Сделать карусель / видео / идею / идею Лаборатории» from any of them (draft post, plan idea, Lab idea).
 */
import { and, desc, eq, gte, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import type { Session } from "@/lib/auth";
import { NotFound, UserError } from "@/lib/crm/errors";
import { mutate, userActor, withTx } from "@/lib/mutate";
import { createPost, getBrand, logEvent } from "@/lib/posts";
import { createIdea as createLabIdea } from "@/lib/lab/experiments";
import { upcomingOccasions, rigaToday } from "@/lib/content-core/seasonal";
import { rankViral, viralBrief, type RankedViralVideo, type ViralSourceStatus, type ViralNetwork } from "@/lib/content-core/viral-videos";
import { normalizeTelegramChannel } from "@/lib/content-core/viral-parsers";
import { getSetting } from "@/lib/settings";
import { ymd } from "@/lib/time";
import { assertContent, assertScope } from "./access";
import { createIdea } from "./ideas";
import { isGeo, networkOf, fetchSuggestions } from "./trends";
import { matchesNiche } from "@/lib/content-core/trends";
import { nicheTag, saveYoutubeQueries, youtubeQueriesOf } from "./trends-youtube";
import { instagramRivals, type InstagramRivals } from "@/lib/search/instagram-rivals";
import { safeFetch } from "@/lib/safe-fetch";
import { addDaysYmd, isYmd, mondayOf, trendBrief, type BriefLang } from "./pure";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Card = typeof schema.trendCards.$inferSelect;

const langOf = async (business: Business): Promise<BriefLang> => {
  const l = (await getBrand(business)).defaultLanguages?.[0];
  return l === "lv" || l === "en" ? l : "ru";
};

// ------------------------------------------------------------------ cards

/** A card is shown only with a source link and a date, not hidden and not expired. */
/**
 * «Общие» for a brand (lead 09.12): the country's top Wikipedia articles (Puzuris, Ogres novads, Jupiters…) are not trends for a sauna
 * club or a curtains shop — a Wikipedia-only card is shown only when it matches the brand's niche words (the same `matchesNiche` the
 * refresh uses for «В вашей нише»). Google Trends cards (news with a headline) stay. Pure.
 */
export function relevantGeneral<T extends { kind: string; title: string; angle: string | null }>(cards: readonly T[], keywords: readonly string[]): T[] {
  return cards.filter((c) => c.kind !== "wikipedia" || matchesNiche({ id: "", source: "wikipedia", title: c.title, date: "", url: "", headline: c.angle ? { title: c.angle, url: "" } : undefined }, [...keywords]));
}

export async function listCards(s: Session, o: { business: Business; level: "general" | "niche"; limit?: number; keywords?: readonly string[] }): Promise<Card[]> {
  assertScope(s, o.business);
  const C = schema.trendCards;
  const limit = o.limit ?? 40;
  const rows = await db().select().from(C).where(and(
    eq(C.level, o.level), isNotNull(C.sourceUrl), isNotNull(C.observedAt), ne(C.status, "hidden"),
    o.level === "general" ? isNull(C.business) : eq(C.business, o.business),
    or(isNull(C.expiresAt), gte(C.expiresAt, new Date())),
  )).orderBy(desc(C.observedAt), desc(C.createdAt)).limit(o.level === "general" ? limit * 4 : limit);
  if (o.level !== "general") return rows;
  const keywords = o.keywords ?? ((await getBrand(o.business)).nicheKeywords as string[] | null) ?? [];
  return relevantGeneral(rows, keywords).slice(0, limit);
}

export async function hideCard(s: Session, id: string): Promise<void> {
  if (!UUID.test(id)) throw new NotFound("Тренд не найден.");
  assertContent(s, "content.write", null);
  await db().update(schema.trendCards).set({ status: "hidden" }).where(eq(schema.trendCards.id, id));
}

// ------------------------------------------------------------------ season

export type SeasonItem = { id: string; date: string; daysLeft: number; name: string; starter: string; preset: string; prepare: boolean; custom: boolean; cardId?: string };

export async function seasonView(s: Session, business: Business, horizon = 90): Promise<SeasonItem[]> {
  assertScope(s, business);
  const today = rigaToday();
  const base: SeasonItem[] = upcomingOccasions(today, horizon, 12).map((o) => ({
    id: o.id, date: ymd(o.date), daysLeft: o.daysLeft, name: o.name.ru, starter: o.starter.ru, preset: o.preset, prepare: o.prepare, custom: false,
  }));
  const todayYmd = ymd(today);
  const customs = await db().select().from(schema.trendCards).where(and(eq(schema.trendCards.level, "season"), eq(schema.trendCards.kind, "custom"), or(eq(schema.trendCards.business, business), isNull(schema.trendCards.business)), ne(schema.trendCards.status, "hidden")));
  for (const c of customs) {
    const date = String((c.evidence as { date?: string }).date ?? "");
    if (!isYmd(date) || date < todayYmd || date > addDaysYmd(todayYmd, horizon)) continue;
    base.push({ id: `custom-${c.id}`, date, daysLeft: Math.round((Date.parse(date) - Date.parse(todayYmd)) / 86_400_000), name: c.title, starter: c.angle ?? "", preset: "brand", prepare: false, custom: true, cardId: c.id });
  }
  return base.sort((a, b) => a.date.localeCompare(b.date));
}

/** The owner's own date (a shop anniversary, a local event): it lands in the season list and in the plan. */
export async function addCustomOccasion(s: Session, business: Business, o: { title: string; date: string; note?: string }): Promise<Card> {
  assertContent(s, "content.write", business);
  assertScope(s, business);
  const title = o.title.replace(/\s+/g, " ").trim().slice(0, 120);
  if (!title) throw new UserError("Назовите повод.");
  if (!isYmd(o.date)) throw new UserError("Укажите дату повода.");
  const [row] = await db().insert(schema.trendCards).values({
    business, level: "season", kind: "custom", title, angle: (o.note ?? "").trim().slice(0, 280) || null, evidence: { date: o.date, own: true },
    sourceUrl: "/content/trends?tab=season", observedAt: new Date(), expiresAt: new Date(`${o.date}T23:59:59Z`), dedupeKey: `season:custom:${business}:${o.date}:${title.toLowerCase().slice(0, 60)}`,
  }).onConflictDoNothing().returning();
  if (!row) throw new UserError("Такой повод уже добавлен.", 409);
  return row;
}

// ------------------------------------------------------------------ manual trends

export async function listManual(s: Session, business: Business) {
  assertScope(s, business);
  const from = addDaysYmd(mondayOf(ymd(new Date())), -7);
  return db().select().from(schema.manualTrends).where(and(or(eq(schema.manualTrends.business, business), isNull(schema.manualTrends.business)), sql`${schema.manualTrends.week} >= ${from}`)).orderBy(desc(schema.manualTrends.week), desc(schema.manualTrends.createdAt)).limit(40);
}

export async function addManual(s: Session, business: Business, o: { title: string; url?: string; note?: string; network?: string }) {
  assertContent(s, "content.write", business);
  assertScope(s, business);
  const title = o.title.replace(/\s+/g, " ").trim().slice(0, 160);
  if (!title) throw new UserError("Опишите тренд одной строкой.");
  const url = (o.url ?? "").trim();
  if (url && !/^https:\/\/\S+$/iu.test(url)) throw new UserError("Ссылка должна начинаться с https://");
  const network = ["tiktok", "instagram", "youtube", "reddit", "other"].includes(o.network ?? "") ? o.network! : "tiktok";
  const [row] = await db().insert(schema.manualTrends).values({ business, week: mondayOf(ymd(new Date())), network, title, url: url || null, note: (o.note ?? "").trim().slice(0, 400) || null, createdBy: s.userId }).returning();
  return row;
}

export async function removeManual(s: Session, id: string) {
  if (!UUID.test(id)) throw new NotFound("Тренд не найден.");
  assertContent(s, "content.write", null);
  await db().delete(schema.manualTrends).where(eq(schema.manualTrends.id, id));
}

// ------------------------------------------------------------------ viral

export type ViralView = { videos: RankedViralVideo[]; links: { id: string; network: ViralNetwork; title: string; url: string; channel: string | null; brandSafe: boolean }[]; sources: ViralSourceStatus[] };

export async function viralView(s: Session, business: Business): Promise<ViralView> {
  assertScope(s, business);
  const brand = await getBrand(business);
  const rows = await db().select().from(schema.viralVideos).orderBy(desc(schema.viralVideos.fetchedAt)).limit(400);
  const now = Date.now();
  // a niche video found for the OTHER business never shows here (brands are never mixed)
  const otherNiche = (tags: string[]) => tags.some((t) => t.startsWith("~niche:")) && !tags.includes(nicheTag(business));
  const withStats = rows.filter((r) => r.views !== null && r.publishedAt && r.url && !otherNiche(r.tags)).map((r) => ({
    id: r.id, network: r.network as ViralNetwork, title: r.title, url: r.url!, views: r.views!, publishedAt: r.publishedAt!.toISOString(), hashtags: r.tags.filter((t) => !t.startsWith("~")), velocity: r.velocity ?? 0,
    source: r.tags.includes(nicheTag(business)) ? "youtube:search" : "db", fetchedAt: r.fetchedAt.toISOString(), author: r.channel ?? undefined,
  }));
  const keywords = await youtubeQueriesOf(business, (brand.nicheKeywords ?? []) as string[]);
  const videos = rankViral(withStats, { keywords: [...new Set([...keywords, ...((brand.nicheKeywords ?? []) as string[])])], now, limit: 12 });
  const links = rows.filter((r) => (r.views === null || !r.publishedAt) && r.url && r.brandSafe).slice(0, 30).map((r) => ({ id: r.id, network: r.network as ViralNetwork, title: r.title, url: r.url!, channel: r.channel, brandSafe: r.brandSafe }));
  const st = await getSetting("content.trend_sources");
  const sources: ViralSourceStatus[] = (["youtube", "telegram"] as const).map((n) => ({ network: n, state: st[n]?.state ?? "off", reason: (st[n]?.reason ?? (st[n] ? undefined : n === "youtube" ? "no-key" : "no-channels")) as ViralSourceStatus["reason"], items: st[n]?.items ?? 0 }));
  return { videos, links, sources };
}

// ------------------------------------------------------------------ brand trend settings

export async function updateTrendSettings(s: Session, business: Business, o: { geo?: string; keywords?: string[]; competitors?: string[]; telegramChannels?: string[]; youtubeQueries?: string[] }) {
  assertContent(s, "content.write", business);
  assertScope(s, business);
  const brand = await getBrand(business);
  const set: Partial<typeof schema.brand.$inferInsert> = { updatedAt: new Date() };
  if (o.geo !== undefined) { if (!isGeo(o.geo)) throw new UserError("Неизвестная страна."); set.trendGeo = o.geo; }
  if (o.keywords) set.nicheKeywords = [...new Set(o.keywords.map((k) => k.replace(/\s+/g, " ").trim()).filter((k) => k.length >= 2 && k.length <= 40))].slice(0, 12);
  if (o.competitors) set.competitors = [...new Set(o.competitors.map((c) => c.trim().replace(/^@/, "").toLowerCase()).filter((c) => /^[a-z0-9._]{2,30}$/.test(c)))].slice(0, 10);
  if (o.telegramChannels) {
    const ch = [...new Set(o.telegramChannels.map((c) => normalizeTelegramChannel(c)).filter((c): c is string => Boolean(c)))].slice(0, 8);
    set.kitAssets = { ...(brand.kitAssets as Record<string, unknown>), telegramChannels: ch };
  }
  if (o.youtubeQueries) await saveYoutubeQueries(business, o.youtubeQueries);
  await withTx(async (tx) => {
    await tx.update(schema.brand).set(set).where(eq(schema.brand.id, business === "homestory" ? 2 : 1));
    await mutate(tx, { entityType: "brand", entityId: String(business === "homestory" ? 2 : 1), actor: userActor(s.userId), changes: Object.fromEntries(Object.keys(set).filter((k) => k !== "updatedAt").map((k) => [k, [null, "updated"]])) });
  }).catch(async () => { await db().update(schema.brand).set(set).where(eq(schema.brand.id, business === "homestory" ? 2 : 1)); });
  return getBrand(business);
}

/** What people type for the niche words of the business (public autocomplete, no key): a preview for the settings and the niche tab. */
export async function nicheSuggest(s: Session, business: Business, words?: string[], fetcher: typeof safeFetch = safeFetch) {
  assertScope(s, business);
  const brand = await getBrand(business);
  const list = (words?.length ? words : ((brand.nicheKeywords ?? []) as string[])).map((w) => w.trim()).filter(Boolean).slice(0, 6);
  const geo = isGeo(brand.trendGeo) ? brand.trendGeo : "LV";
  return { geo, groups: list.length ? await fetchSuggestions(list, geo, fetcher) : [] };
}

/** Best recent posts of the competitors (Instagram business_discovery, read-only, with the business's own connected account). Never stored, never sent to a model. */
export async function competitorPosts(s: Session, business: Business): Promise<InstagramRivals> {
  assertScope(s, business);
  return instagramRivals(business);
}

// ------------------------------------------------------------------ «Сделать карусель / видео / идею»

export type SourceRef = { type: "card" | "manual" | "viral" | "occasion"; id: string };
export type Source = { title: string; angle: string | null; url: string | null; kind: string; ideaSource: "trend" | "occasion"; preset?: string; date?: string; ownBrief?: (lang: BriefLang, kind: "carousel" | "video") => string };

export async function resolveSource(s: Session, ref: SourceRef, business: Business): Promise<Source> {
  if (ref.type === "card") {
    if (!UUID.test(ref.id)) throw new NotFound("Тренд не найден.");
    const [c] = await db().select().from(schema.trendCards).where(eq(schema.trendCards.id, ref.id));
    if (!c || (c.business && c.business !== business) || !c.sourceUrl) throw new NotFound("Тренд не найден.");
    return { title: c.title, angle: c.angle, url: c.sourceUrl.startsWith("http") ? c.sourceUrl : null, kind: c.kind, ideaSource: c.level === "season" ? "occasion" : "trend", date: c.level === "season" ? String((c.evidence as { date?: string }).date ?? "") : undefined };
  }
  if (ref.type === "manual") {
    if (!UUID.test(ref.id)) throw new NotFound("Тренд не найден.");
    const [m] = await db().select().from(schema.manualTrends).where(eq(schema.manualTrends.id, ref.id));
    if (!m || (m.business && m.business !== business)) throw new NotFound("Тренд не найден.");
    return { title: m.title, angle: m.note, url: m.url, kind: "manual", ideaSource: "trend" };
  }
  if (ref.type === "viral") {
    if (!UUID.test(ref.id)) throw new NotFound("Ролик не найден.");
    const [v] = await db().select().from(schema.viralVideos).where(eq(schema.viralVideos.id, ref.id));
    if (!v?.url) throw new NotFound("Ролик не найден.");
    return { title: v.title, angle: null, url: v.url, kind: "viral", ideaSource: "trend", ownBrief: (lang) => viralBrief({ title: v.title, url: v.url!, network: (networkOf(v.url!) ?? "youtube") as ViralNetwork }, lang) };
  }
  const o = upcomingOccasions(rigaToday(), 400, 40).find((x) => x.id === ref.id);
  if (!o) throw new NotFound("Повод не найден.");
  return { title: o.name.ru, angle: o.starter.ru.trim(), url: null, kind: "season", ideaSource: "occasion", preset: o.preset, date: ymd(o.date), ownBrief: (lang) => `${o.starter[lang]}${o.name[lang]}. Условия, цены и даты — только из вашего текста.` };
}

export type FromTrend = { action: "carousel" | "video" | "idea" | "lab"; business: Business; date?: string | null };

/** One entry point for the card buttons. Drafts are manual (the studio fills them in); nothing is published or sent. */
export async function fromTrend(s: Session, ref: SourceRef, o: FromTrend): Promise<{ postId?: string; ideaId?: string; labItemId?: string }> {
  assertContent(s, "content.write", o.business);
  assertScope(s, o.business);
  const src = await resolveSource(s, ref, o.business);
  const lang = await langOf(o.business);
  if (o.action === "carousel" || o.action === "video") {
    const brief = src.ownBrief ? src.ownBrief(lang, o.action) : trendBrief({ title: src.title, angle: src.angle, sourceUrl: src.url }, o.action, lang);
    const post = await createPost({ format: o.action === "video" ? "reel" : "carousel", business: o.business, brief, userId: s.userId, autoGenerate: false, scheduledAt: null });
    await db().update(schema.posts).set({ origin: src.ideaSource === "occasion" ? "occasion" : "trend", preset: src.preset ?? null }).where(eq(schema.posts.id, post.id));
    await logEvent(post.id, "from_trend", `Из тренда: ${src.title.slice(0, 120)}`, s.userId);
    if (ref.type === "card") await db().update(schema.trendCards).set({ status: "used" }).where(and(eq(schema.trendCards.id, ref.id), ne(schema.trendCards.status, "hidden")));
    return { postId: post.id };
  }
  if (o.action === "idea") {
    const idea = await createIdea(s, {
      title: src.title, format: "carousel", business: o.business, hook: src.angle ?? "", date: o.date ?? src.date ?? null, source: src.ideaSource,
      details: { trendRef: ref, sourceUrl: src.url, placeholder: false },
    });
    return { ideaId: idea.id };
  }
  assertContent(s, "entity.write", o.business, "Недостаточно прав: идею в Лабораторию передаёт менеджер.");
  const item = await withTx((tx) => createLabIdea(tx, { title: src.title, body: [src.angle, src.url ? `Источник: ${src.url}` : ""].filter(Boolean).join("\n"), business: o.business, sourceKind: "data", sourceRef: `${ref.type}:${ref.id}` }, userActor(s.userId)));
  return { labItemId: item.id };
}

