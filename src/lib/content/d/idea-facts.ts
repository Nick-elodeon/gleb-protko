/**
 * Facts of the idea generator (`content_idea_generator`, agents.ts): the plan window (`planWindow`, frozen on the run) plus
 *   performance   — media_insights ⨝ posts of the business, 120 days: top/bottom 5 and per-format averages (aggregates only);
 *   offers        — active price items and catalog items (their numbers become «allowed» for the checks);
 *   knowledge     — every active kind (~3000 chars), health sentences removed;
 *   pool          — materials the pool gate lets an AI see (description and tags only, never the person's note, never pixels);
 *   shots         — the shot list of the business + gaps of the ad creatives (if any);
 *   past          — ideas (120 days, newest first), briefs and first caption lines: the dedup base;
 *   search_demand — top keywords LV/RU; competitors and trends — only as `<untrusted>`;
 *   voice, calendar (occasions + seasons of the business), languages (RU≈60% unless the brand says otherwise).
 * Privacy: no contacts, conversations, reviews, health data or Altegio visits are read here. Every text goes through the same
 * sentence filter as the plan (`textHasSpecialCategory`): a health word never reaches the model.
 */
import { ruShareOf } from "./plan-mix";
import { and, desc, eq, gte, inArray, isNull, ne, notInArray, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import type { UntrustedText } from "@/lib/ai";
import { textHasSpecialCategory } from "@/lib/ai/classes";
import { getBrand } from "@/lib/posts";
import { aiMayDescribe, describePeoplelessOn } from "@/lib/pool/gate";
import { ymd } from "@/lib/time";
import type { PlanWindowFacts } from "./plan-data";
import { addDaysYmd, labelYmd, FORMAT_LABEL, type Fmt, type SelectContext, type Biz } from "./pure";
import { notPanelOutput, notPublishedImport } from "@/lib/pool/published-import";

const clean = (t: string | null | undefined) => (t ?? "").split(/(?<=[.!?…;\n])\s+/u).filter((x) => !textHasSpecialCategory(x)).join(" ").replace(/\s+/g, " ").trim();
const firstLine = (t: string | null | undefined) => clean((t ?? "").split("\n").map((x) => x.trim()).find(Boolean) ?? "").slice(0, 120);

/** ≈ 14k tokens of input (Cyrillic ≈ 2.5 chars per token): the facts are trimmed to this before the call. */
export const IDEA_FACTS_MAX_CHARS = 32_000;

export type PoolRef = { materialId: string; assetId: string | null; kind: string };
export type IdeaFactsBundle = {
  facts: Record<string, unknown>;
  untrusted: UntrustedText[];
  /** What the code needs to check and score the candidates (never sent to the model). */
  select: SelectContext;
  /** Pool ref (m1…) → material. */
  pool: Record<string, PoolRef>;
  slots: PlanWindowFacts["slots"];
};

export type IdeaFactsInput = { from: string; days: number; planRunId?: string | null; priorRubrics?: Record<string, number>; priorTitles?: string[]; now?: Date };

type Perf = { ref: string; format: Fmt; rubric: string | null; first_line: string; rate: number; reach: number };

/** Aggregated post metrics of the last 120 days (only posts of this business: the join with `posts` decides). */
async function performanceOf(business: Business, w: PlanWindowFacts, now: Date) {
  const P = schema.posts, M = schema.mediaInsights;
  const since = new Date(now.getTime() - 120 * 86_400_000);
  const rows = await db().select({ id: P.id, format: P.format, caption: P.caption, pillar: P.pillar, ideaId: P.ideaId, reach: M.reach, saves: M.saves, shares: M.shares, comments: M.comments })
    .from(M).innerJoin(P, eq(P.id, M.postId))
    .where(and(eq(P.business, business), sql`coalesce(${M.postedAt}, ${P.publishedAt}, ${P.createdAt}) >= ${since.toISOString()}::timestamptz`))
    .orderBy(desc(M.reach)).limit(300);
  const ideaIds = [...new Set(rows.map((r) => r.ideaId).filter((x): x is string => !!x))];
  const ideas = ideaIds.length ? await db().select({ id: schema.contentIdeas.id, details: schema.contentIdeas.details }).from(schema.contentIdeas).where(inArray(schema.contentIdeas.id, ideaIds)) : [];
  const rubricOf = (r: (typeof rows)[number]) => {
    const fromIdea = (ideas.find((i) => i.id === r.ideaId)?.details as { rubric?: string } | undefined)?.rubric;
    return fromIdea ?? w.rubrics.find((x) => x.pillar === r.pillar)?.key ?? null;
  };
  const rated = rows.filter((r) => r.reach >= 30).map((r) => ({ r, rate: (r.saves + r.shares + r.comments) / r.reach }));
  if (!rated.length) return { block: { note: "Пока нет данных по охвату: опирайся на calendar, search_demand и pool." }, prior: {}, top: new Set<string>(), refs: [] as string[] };
  rated.sort((a, b) => b.rate - a.rate);
  const toPerf = (x: (typeof rated)[number], ref: string): Perf => ({ ref, format: x.r.format, rubric: rubricOf(x.r), first_line: firstLine(x.r.caption), rate: Math.round(x.rate * 1000) / 10, reach: x.r.reach });
  const top = rated.slice(0, 5).map((x, i) => toPerf(x, `p${i + 1}`));
  const bottom = rated.length > 5 ? rated.slice(-Math.min(5, rated.length - 5)).reverse().map((x, i) => toPerf(x, `p${i + 6}`)) : [];
  const byFormat: { format: Fmt; label: string; posts: number; avg_rate: number }[] = [];
  for (const f of ["reel", "carousel", "post", "story"] as Fmt[]) {
    const xs = rated.filter((x) => x.r.format === f);
    if (xs.length) byFormat.push({ format: f, label: FORMAT_LABEL[f], posts: xs.length, avg_rate: Math.round((xs.reduce((a, x) => a + x.rate, 0) / xs.length) * 1000) / 10 });
  }
  const best = Math.max(...byFormat.filter((b) => b.posts >= 2).map((b) => b.avg_rate), 0);
  const prior: Partial<Record<Fmt, number>> = {};
  if (best > 0) for (const b of byFormat) if (b.posts >= 2) prior[b.format] = Math.round((b.avg_rate / best) * 100) / 100;
  return {
    block: { metric: "rate = (сохранения + репосты + комментарии) на 100 охвата", top, bottom, by_format: byFormat },
    prior, top: new Set(top.map((t) => t.ref)), refs: [...top, ...bottom].map((p) => p.ref),
  };
}

/** Everything the generator may know for one week of the plan window. */
export async function ideaFacts(business: Business, w: PlanWindowFacts, o: IdeaFactsInput): Promise<IdeaFactsBundle> {
  const now = o.now ?? new Date();
  const to = addDaysYmd(o.from, o.days);
  const slots = w.slots.filter((s) => s.date >= o.from && s.date < to);
  const brand = await getBrand(business);
  const kit = (brand.kitAssets ?? {}) as Record<string, unknown>;
  const allowed: string[] = [w.allowedText];

  // performance
  const perf = await performanceOf(business, w, now).catch(() => ({ block: { note: "Метрики недоступны." }, prior: {}, top: new Set<string>(), refs: [] as string[] }));

  // offers: price list + catalog (numbers become allowed)
  const PI = schema.priceItems;
  const prices = await db().select().from(PI).where(and(eq(PI.business, business), eq(PI.active, true))).orderBy(PI.sort, PI.name).limit(30);
  const offers: Record<string, unknown>[] = [];
  for (const p of prices) {
    const name = clean(p.name);
    if (!name || Number(p.price) <= 0) continue;
    offers.push({ ref: `o${offers.length + 1}`, group: clean(p.group) || undefined, name, unit: p.unit, price_eur: Number(p.price), ...(p.durationMin ? { duration_min: p.durationMin } : {}) });
    allowed.push(`${p.name}: ${Number(p.price)} €; ${p.price}; ${p.durationMin ?? "-"} мин`);
  }
  const cat = await db().select({ title: schema.catalogItems.title, priceText: schema.catalogItems.priceText }).from(schema.catalogItems)
    .where(and(eq(schema.catalogItems.business, business), eq(schema.catalogItems.status, "active"))).orderBy(desc(schema.catalogItems.updatedAt)).limit(15);
  for (const c of cat) {
    const name = clean(c.title).slice(0, 120);
    if (!name) continue;
    offers.push({ ref: `o${offers.length + 1}`, name, ...(c.priceText ? { price_text: clean(c.priceText).slice(0, 40) } : {}) });
    allowed.push(`${c.title}: ${c.priceText ?? "-"};`);
  }

  // knowledge: every active kind, ~3000 chars
  const K = schema.knowledgeEntries;
  const kn = await db().select({ kind: K.kind, title: K.title, content: K.content }).from(K).where(and(eq(K.business, business), eq(K.status, "active"))).orderBy(K.kind, desc(K.updatedAt)).limit(40);
  let kBudget = 3000;
  const knowledge: { ref: string; kind: string; title: string; text: string }[] = [];
  for (const k of kn) {
    if (kBudget <= 0) break;
    const text = clean(k.content).slice(0, Math.min(700, kBudget));
    const title = clean(k.title).slice(0, 100);
    if (!text && !title) continue;
    kBudget -= text.length + title.length;
    knowledge.push({ ref: `k${knowledge.length + 1}`, kind: k.kind, title, text });
    allowed.push(text);
  }

  // pool: only what the gate lets an AI see; description and tags, never the note, never the file
  const MI = schema.materialItems;
  const mats = await db().select({ m: MI, dataClass: schema.assets.dataClass }).from(MI).leftJoin(schema.assets, eq(schema.assets.id, MI.assetId))
    .where(and(eq(MI.business, business), isNull(MI.deletedAt), inArray(MI.state, ["inbox", "ready"]), eq(MI.ingestState, "done"), eq(MI.sensitive, false), eq(MI.minorsPossible, false), inArray(MI.kind, ["photo", "video"]), notPublishedImport(), notPanelOutput()))
    .orderBy(sql`${MI.usesCount} asc`, sql`${MI.capturedAt} desc nulls last`).limit(150);
  const peopleless = await describePeoplelessOn(business).catch(() => false);
  const pool: Record<string, PoolRef> = {};
  const poolFacts: Record<string, unknown>[] = [];
  for (const { m, dataClass } of mats) {
    if (poolFacts.length >= 40) break;
    if (!m.assetId || m.sourceState !== "live") continue;
    if (!aiMayDescribe(m, { describePeopleless: peopleless, assetClass: dataClass }).ok) continue;
    const about = clean(m.description || m.title).slice(0, 160);
    const tags = [...new Set([...(m.tagsManual ?? []), ...(m.tagsAi ?? [])].map((t) => String(t).trim()).filter((t) => t && !textHasSpecialCategory(t)))].slice(0, 8);
    if (!about && !tags.length) continue;
    const ref = `m${poolFacts.length + 1}`;
    pool[ref] = { materialId: m.id, assetId: m.assetId, kind: m.kind };
    poolFacts.push({ ref, kind: m.kind, about, tags, ...(m.orientation ? { orientation: m.orientation } : {}), uses: m.usesCount });
  }

  // shots + gaps of the ad creatives
  const { SHOTS } = await import("@/lib/marketing/creative/catalog");
  const prefix = business === "polar" ? "P-" : "H-";
  const shots = Object.entries(SHOTS).filter(([id]) => id.startsWith(prefix)).map(([id, what]) => ({ id, what: clean(what.replace(/со спины/giu, "сзади")) })).filter((x) => x.what);
  let shotGaps: { angle: string; shots: string[] }[] = [];
  try {
    const { gaps, loadCreatives } = await import("@/lib/marketing/creative/analytics");
    shotGaps = gaps(business, await loadCreatives(business, ymd(now))).slice(0, 6);
  } catch { /* no ads data */ }

  // past: ideas 120 days newest first (not this run's own proposals), briefs and first caption lines
  const CI = schema.contentIdeas;
  const since = new Date(now.getTime() - 120 * 86_400_000);
  const ideaRows = await db().select({ title: CI.title, hook: CI.hook }).from(CI)
    .where(and(eq(CI.business, business), gte(CI.createdAt, since), ne(CI.status, "dropped"), o.planRunId ? or(isNull(CI.planRunId), ne(CI.planRunId, o.planRunId)) : undefined))
    .orderBy(desc(CI.createdAt)).limit(120);
  const postRows = await db().select({ brief: schema.posts.brief, caption: schema.posts.caption }).from(schema.posts)
    .where(and(eq(schema.posts.business, business), gte(schema.posts.createdAt, since), notInArray(schema.posts.status, ["rejected"]))).orderBy(desc(schema.posts.createdAt)).limit(60);
  const pastAll = [
    ...(o.priorTitles ?? []),
    ...ideaRows.map((r) => clean(`${r.title} ${r.hook}`)),
    ...postRows.flatMap((r) => [clean(r.brief.split("\n")[0] ?? "").slice(0, 160), firstLine(r.caption)]),
  ].filter((t) => t.length >= 6);
  const pastFacts = [...new Set([...(o.priorTitles ?? []), ...ideaRows.map((r) => clean(r.title)), ...postRows.map((r) => firstLine(r.caption))].filter((t) => t.length >= 6).map((t) => t.slice(0, 90)))];

  // search demand: top keywords with the latest monthly volume
  const KW = schema.kwKeywords, KM = schema.kwMetricsMonthly;
  const kwRows = await db().select({ lang: KW.lang, text: KW.text, intent: KW.intent, searches: sql<number | null>`(select ${KM.avgMonthlySearches} from ${KM} where ${KM.keywordId} = ${KW.id} order by ${KM.month} desc limit 1)` })
    .from(KW).where(and(eq(KW.business, business), inArray(KW.lang, ["lv", "ru"] as never), inArray(KW.status, ["active", "idea"]), notInArray(KW.intent, ["negative", "brand", "competitor_brand"])))
    .orderBy(sql`4 desc nulls last`).limit(20).catch(() => [] as { lang: string; text: string; intent: string; searches: number | null }[]);
  const search = kwRows.filter((k) => !textHasSpecialCategory(k.text)).map((k, i) => ({ ref: `s${i + 1}`, lang: k.lang, text: k.text.slice(0, 80), intent: k.intent, ...(k.searches != null ? { searches_month: k.searches } : {}) }));

  // competitors (latest digest) and trends: untrusted
  const untrusted: UntrustedText[] = [];
  const [dig] = await db().select({ items: schema.competitorDigests.items, text: schema.competitorDigests.text, week: schema.competitorDigests.weekStart }).from(schema.competitorDigests)
    .where(eq(schema.competitorDigests.business, business)).orderBy(desc(schema.competitorDigests.weekStart)).limit(1);
  if (dig) {
    const text = clean([...(dig.items ?? []).map((i) => `${i.summary}${i.implication ? ` — ${i.implication}` : ""}`), dig.text].filter(Boolean).join("\n")).slice(0, 1500);
    if (text) untrusted.push({ source: `конкуренты (сводка недели ${dig.week})`, text });
  }
  const T = schema.trendCards;
  const trendRows = await db().select({ title: T.title, angle: T.angle, level: T.level }).from(T)
    .where(and(eq(T.status, "new"), or(inArray(T.level, ["niche", "manual"]), and(eq(T.level, "general"), eq(T.business, business))), or(eq(T.business, business), isNull(T.business)), or(isNull(T.expiresAt), gte(T.expiresAt, now))))
    .orderBy(desc(T.observedAt)).limit(10);
  const trends = trendRows.map((t) => clean(`${t.title}${t.angle ? ` — ${t.angle}` : ""}`).slice(0, 200)).filter(Boolean);
  if (trends.length) untrusted.push({ source: "тренды (сайты и поиск)", text: trends.join("\n") });

  // voice of the brand (style pack)
  let voice: unknown = null;
  try {
    const { stylePackOf, safeDeep } = await import("@/lib/content/carousel/brand");

    const { voiceForPrompt } = await import("@/lib/content/style-pack");
    voice = safeDeep(voiceForPrompt(stylePackOf(business, brand)));
  } catch { /* the tone of the brand is enough */ }

  // calendar: occasions on a day + seasons of the business
  const calendar = [
    ...w.occasions.filter((x) => x.date >= o.from && x.date < to).map((x) => ({ name: x.name, from: x.date, to: x.date, hint: clean(x.starter).slice(0, 200) })),
    ...(w.seasons ?? []).filter((x) => x.from < to && x.to >= o.from).map((x) => ({ name: x.name, from: x.from, to: x.to, hint: clean(x.hint), ...(x.lang ? { only_lang: x.lang } : {}) })),
  ].map((x, i) => ({ ref: `c${i + 1}`, ...x }));
  for (const c of calendar) allowed.push(`${c.name} ${c.hint}`);

  // languages: the brand's main language is the majority (kit `ruShare` wins; a brand without one of the languages = 0 / 1)
  const langs = (brand.defaultLanguages ?? []) as string[];
  // the first language of the brand settings is the main one (HomeStory / Polar: LV), plan-mix.ts
  const ruShare = ruShareOf(langs, kit.ruShare, business as "polar" | "homestory");

  const rubricsPrior: Record<string, number> = { ...w.history };
  for (const [k, n] of Object.entries(o.priorRubrics ?? {})) rubricsPrior[k] = (rubricsPrior[k] ?? 0) + n;

  const facts: Record<string, unknown> = {
    brand: {
      name: w.brand.name, about: w.brand.about, tone: w.brand.tone, forbidden_claims: w.brand.forbiddenClaims, ctas: w.brand.ctas,
      rules_for_brand: business === "polar"
        ? "@polar: только ощущения, ритуал, дыхание, тишина, температура, правила безопасности, атмосфера, команда. Здоровье — «это к врачу»."
        : "@homestory: шторы, ткани, свет, замер, пошив, монтаж, чистка. Никаких купелей и сауны. Цены и сроки — только из offers.",
    },
    week: { from: o.from, days: o.days },
    slots: slots.map((s, i) => ({ slot: i + 1, date: s.date, day: labelYmd(s.date), time: s.time, format: s.format })),
    rubrics: w.rubrics.map((r) => ({ key: r.key, label: r.label, share_percent: r.share, risk: r.risk, formats: r.formats ?? "любой" })),
    rubric_history: rubricsPrior,
    languages: { allowed: ["ru", "lv"], target_ru_percent: Math.round(ruShare * 100) },
    performance: perf.block,
    offers: offers.length ? offers : { note: "Цен в фактах нет: не называй цены и сроки." },
    knowledge,
    pool: poolFacts.length ? poolFacts : { note: "Готовых материалов нет: укажи shots_needed." },
    shots, ...(shotGaps.length ? { shot_gaps: shotGaps } : {}),
    calendar,
    search_demand: search.length ? search : { note: "Данных о поиске нет." },
    past: pastFacts.slice(0, 80),
    ...(voice ? { voice } : {}),
    expected_candidates: slots.length * 3,
  };
  // keep the input ≲ 14k tokens: the dedup base stays full in code, the model sees less
  const size = () => JSON.stringify(facts).length;
  if (size() > IDEA_FACTS_MAX_CHARS) facts.past = pastFacts.slice(0, 40);
  if (size() > IDEA_FACTS_MAX_CHARS && poolFacts.length > 25) facts.pool = poolFacts.slice(0, 25);
  if (size() > IDEA_FACTS_MAX_CHARS) facts.knowledge = knowledge.map((k) => ({ ...k, text: k.text.slice(0, 250) }));
  if (size() > IDEA_FACTS_MAX_CHARS && search.length > 10) facts.search_demand = search.slice(0, 10);
  if (size() > IDEA_FACTS_MAX_CHARS) delete facts.voice;
  // Last line of defence: a health word anywhere would send the whole run to a person (`special_category`) — drop such sentences.
  const { safeDeep } = await import("@/lib/content/carousel/brand");
  for (const k of Object.keys(facts)) facts[k] = safeDeep(facts[k]);
  const visiblePool = Array.isArray(facts.pool) ? new Set((facts.pool as { ref: string }[]).map((p) => p.ref)) : new Set<string>();
  for (const ref of Object.keys(pool)) if (!visiblePool.has(ref)) delete pool[ref];

  const refs = new Set<string>([
    ...perf.refs, ...offers.map((x) => String(x.ref)), ...knowledge.map((k) => k.ref), ...Object.keys(pool), ...search.map((s) => s.ref), ...calendar.map((c) => c.ref), ...shots.map((s) => s.id),
  ]);
  const select: SelectContext = {
    business: business as Biz, slots, rubrics: w.rubrics, history: rubricsPrior, past: pastAll, refs,
    pool: new Map(Object.entries(pool).map(([ref, p]) => [ref, { kind: p.kind }])), shots: new Set(shots.map((s) => s.id)),
    formatPrior: perf.prior, topRefs: perf.top, calendar: calendar.map((c) => ({ ref: c.ref, from: c.from, to: c.to })),
    allowedText: allowed.join(" ; "), forbiddenClaims: brand.forbiddenClaims, ruShare,
  };
  return { facts, untrusted, select, pool, slots };
}
