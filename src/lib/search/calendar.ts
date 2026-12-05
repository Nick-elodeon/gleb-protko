/**
 * «SEO → Календарь» (server): the topic plan of one business, kept in `settings` (`seo.calendar`, per business: no new table).
 * Sources: the keyword core + top Search Console queries (`keyQueries`), cached Keyword Planner demand (`readCached`, the page never calls
 * Google by itself) and our positions (`positionsFor`). The AI only writes titles and cluster names (fast tier, through the gateway);
 * without a key or over the budget the plan still comes out from the numbers. Polar: nothing but phrases and the brand's own text is sent.
 * «Сделать черновик» creates a content idea (source `seo`, `details.seo`) that the plan and draft flow already understand.
 */
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import type { Session } from "@/lib/auth";
import { NotFound, UserError } from "@/lib/crm/errors";
import { AiUnavailable, askJson } from "@/lib/ai";
import { escapeUntrusted } from "@/lib/ai/untrusted";
import { getSetting, setSetting } from "@/lib/settings";
import { getBrand } from "@/lib/posts";
import { ymd } from "@/lib/time";
import { assertContent, assertScope } from "@/lib/content/d/access";
import { createIdea } from "@/lib/content/d/ideas";
import { readCached, volumeKey } from "./demand";
import { positionsFor } from "./gsc-read";
import { keyQueries } from "./rivals";
import {
  MAX_TOPICS, TOPIC_ENRICH_SCHEMA, applyEnrichment, assignDates, baselineTopics, countByStatus, isDate, readTopics, seoDetails, syncWithIdea, topicFromIdea, topicPrompt, topicId,
  type KeywordRow, type SeoTopic, type TopicLang, type TopicStatus,
} from "./calendar-pure";

export const SEO_CALENDAR_AGENT = "seo_topic_plan";

async function load(business: Business): Promise<SeoTopic[]> {
  return readTopics((await getSetting("seo.calendar", business)).topics);
}
async function save(business: Business, topics: SeoTopic[]) {
  await setSetting("seo.calendar", { topics: topics.slice(0, MAX_TOPICS), updatedAt: new Date().toISOString() }, business);
}

export type CalendarView = { business: Business; topics: SeoTopic[]; counts: ReturnType<typeof countByStatus>; updatedAt: string | null; today: string };

/** The plan with every topic following its content idea (a finished idea = «Готово»). */
export async function calendarView(s: Session, business: Business, now = new Date()): Promise<CalendarView> {
  assertScope(s, business);
  const stored = await load(business);
  const ids = stored.map((t) => t.ideaId).filter((x): x is string => Boolean(x));
  const ideas = ids.length ? await db().select({ id: schema.contentIdeas.id, status: schema.contentIdeas.status, postId: schema.contentIdeas.postId }).from(schema.contentIdeas)
    .where(and(inArray(schema.contentIdeas.id, ids), eq(schema.contentIdeas.business, business))) : [];
  const byId = new Map(ideas.map((i) => [i.id, i]));
  const topics = stored.map((t) => syncWithIdea(t, t.ideaId ? byId.get(t.ideaId) ?? null : null));
  const meta = await getSetting("seo.calendar", business);
  return { business, topics, counts: countByStatus(topics), updatedAt: meta.updatedAt, today: ymd(now) };
}

/** Key phrases of the business with demand (cache) and our position. */
export async function keywordRows(business: Business): Promise<KeywordRow[]> {
  const keys = await keyQueries(business, 120);
  if (!keys.length) return [];
  const [cached, ours] = await Promise.all([readCached(keys.map((k) => ({ keyword: k.keyword, lang: k.lang }))), positionsFor(business, keys.map((k) => k.keyword))]);
  return keys.map((k) => {
    const v = cached.volumes.get(volumeKey(k.keyword, k.lang));
    return { keyword: k.keyword, lang: k.lang, cluster: k.cluster, intent: k.intent, volume: v?.google?.avgMonthly ?? null, position: ours.get(k.keyword)?.position ?? null };
  });
}

export type BuildResult = { added: number; total: number; ai: "used" | "off" | "failed"; note: string | null };

/** Adds the next batch of topics (the existing ones stay as they are) and suggests days for the new open ones. */
export async function buildCalendar(s: Session, business: Business, o: { ai?: boolean; now?: Date; perWeek?: number } = {}): Promise<BuildResult> {
  assertContent(s, "content.write", business);
  assertScope(s, business);
  const now = o.now ?? new Date();
  const existing = await load(business);
  const rows = await keywordRows(business);
  if (!rows.length) return { added: 0, total: existing.length, ai: "off", note: "Ядра запросов пока нет: добавьте запросы в «Спросе» или подключите Search Console." };
  let fresh = baselineTopics(rows, existing, 30);
  if (!fresh.length) return { added: 0, total: existing.length, ai: "off", note: "Новых тем нет: все ключевые запросы уже в плане или стоят в топ-3." };
  let ai: BuildResult["ai"] = "off", note: string | null = null;
  if (o.ai !== false) {
    try {
      const brand = await getBrand(business);
      const p = topicPrompt({ brandName: brand.name, about: brand.about, tone: brand.tone, topics: fresh });
      const r = await askJson({
        agentKey: SEO_CALENDAR_AGENT, tier: "fast", feature: "plan", system: p.system, messages: [{ role: "user", content: escapeUntrusted(p.user) }], maxTokens: 4000, timeoutMs: 60_000,
        untrusted: true, entity: { type: "seo_calendar", id: business }, business, createdBy: s.userId, dataClasses: ["C0", "C1"], effort: "low",
        schema: TOPIC_ENRICH_SCHEMA as unknown as Record<string, unknown>, logInput: { mode: "seo_topic_plan", phrases: fresh.length },
      });
      let raw: unknown; try { raw = JSON.parse(r.text); } catch { raw = null; }
      const done = applyEnrichment(fresh, raw);
      fresh = done.topics; ai = done.applied ? "used" : "failed";
      if (!done.applied) note = "ИИ не дал годных названий: оставили сами запросы.";
    } catch (e) {
      if (!(e instanceof AiUnavailable)) throw e;
      ai = "off"; note = "ИИ сейчас недоступен: названия — сами запросы, их можно поправить позже.";
    }
  }
  const merged = assignDates([...existing, ...fresh], ymd(now), { perWeek: o.perWeek });
  await save(business, merged);
  return { added: fresh.length, total: Math.min(merged.length, MAX_TOPICS), ai, note };
}

export async function addTopicsFromIdeas(s: Session, business: Business, items: { keyword: string; lang: TopicLang; volume?: number | null }[], now = new Date()): Promise<{ added: number }> {
  assertContent(s, "content.write", business);
  assertScope(s, business);
  const existing = await load(business);
  const have = new Set(existing.map((t) => t.id));
  const fresh: SeoTopic[] = [];
  for (const i of items.slice(0, 50)) {
    const t = topicFromIdea(i);
    if (t && !have.has(t.id)) { have.add(t.id); fresh.push(t); }
  }
  if (!fresh.length) return { added: 0 };
  await save(business, assignDates([...existing, ...fresh], ymd(now)));
  return { added: fresh.length };
}

export type TopicPatch = { status?: TopicStatus; date?: string | null; title?: string };

export async function updateTopic(s: Session, business: Business, id: string, patch: TopicPatch): Promise<SeoTopic> {
  assertContent(s, "content.write", business);
  assertScope(s, business);
  const topics = await load(business);
  const i = topics.findIndex((t) => t.id === id);
  if (i < 0) throw new NotFound("Тема не найдена.");
  const next = { ...topics[i] };
  if (patch.date !== undefined) { if (patch.date !== null && !isDate(patch.date)) throw new UserError("Неверная дата."); next.date = patch.date; }
  if (patch.status) next.status = patch.status;
  if (patch.title !== undefined) { const title = patch.title.replace(/\s+/g, " ").trim().slice(0, 120); if (title.length < 3) throw new UserError("Название слишком короткое."); next.title = title; }
  topics[i] = next;
  await save(business, topics);
  return next;
}

export async function removeTopic(s: Session, business: Business, id: string): Promise<void> {
  assertContent(s, "content.write", business);
  assertScope(s, business);
  const topics = await load(business);
  if (!topics.some((t) => t.id === id)) throw new NotFound("Тема не найдена.");
  await save(business, topics.filter((t) => t.id !== id));
}

/** One click: a content idea from the topic (`source: seo`, `details.seo`), planned on the topic's day. Repeating the click returns the same idea. */
export async function makeDraft(s: Session, business: Business, id: string): Promise<{ ideaId: string; created: boolean }> {
  assertContent(s, "content.write", business);
  assertScope(s, business);
  const topics = await load(business);
  const i = topics.findIndex((t) => t.id === id);
  if (i < 0) throw new NotFound("Тема не найдена.");
  const t = topics[i];
  if (t.ideaId) {
    const [row] = await db().select({ id: schema.contentIdeas.id, status: schema.contentIdeas.status }).from(schema.contentIdeas).where(and(eq(schema.contentIdeas.id, t.ideaId), eq(schema.contentIdeas.business, business)));
    if (row && row.status !== "dropped") return { ideaId: row.id, created: false };
  }
  const idea = await createIdea(s, {
    title: t.title, format: "post", business, hook: t.reason, date: t.date, source: "seo",
    details: { seo: seoDetails(t), placeholder: false },
  });
  topics[i] = { ...t, ideaId: idea.id, status: t.status === "done" ? "done" : "in_work" };
  await save(business, topics);
  return { ideaId: idea.id, created: true };
}

export { topicId };
