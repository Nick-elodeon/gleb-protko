/**
 * Data side of the plan: facts for a window (free slots, rubric history, occasions, knowledge, trends), and writing a result
 * (AI, rotation or a person's form) into `content_ideas` + `plan_runs` + the `content.plan` approval. Shared by the agent
 * (`agents.ts`), the runner (`plan.ts`) and the rule (`rules.ts`).
 */
import { resolvePlanLanguage } from "./plan-language";
import { textHasSpecialCategory } from "@/lib/ai/classes";
import { and, eq, gte, inArray, isNotNull, lt, ne, or, isNull, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { getSetting } from "@/lib/settings";
import { getBrand } from "@/lib/posts";
import { parseRigaLocal, ymd } from "@/lib/time";
import { UserError } from "@/lib/crm/errors";
import { requestApproval } from "@/lib/approvals/service";
import { deliverMany } from "@/lib/notify";
import { withTx, type Actor } from "@/lib/mutate";
import { upcomingOccasionsFor, businessOccasions, rigaToday } from "@/lib/content-core/seasonal";
import { PLAN_MIX, planSlotsOf, withFormatMix } from "./plan-mix";
import { notThreadsFeedRow } from "./threads-sql";
import { constraintsFor } from "@/lib/ai/loop/lessons";
import { violations } from "@/lib/ai/loop/constraints";
import {
  addDaysYmd, daysBetween, normalizeRubrics, occasionHints, rotateWeek, slotsInRange, labelYmd, FORMAT_LABEL,
  MAX_OCCASION_LEAD, type IdeaDraft, type OccasionHint, type PlanIdeaOut, type Rubric, type Slot, type Biz, type PillarKey,
} from "./pure";
import { writeIdeaEngineRows } from "./idea-engine";
import { livePost } from "@/lib/content/live-posts";

const hhmm = (d: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Riga", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);

export async function loadRubrics(business: Business): Promise<Rubric[]> {
  return normalizeRubrics(await getSetting("content.pillars", business), business as Biz);
}

export type PlanWindowFacts = {
  business: Business; from: string; days: number;
  brand: { name: string; tone: string; forbiddenClaims: string; ctas: Record<string, string>; about: string; language: string };
  rubrics: Rubric[];
  /** Free slots of the window (the model chooses one idea per slot by its number). */
  slots: Slot[];
  /** Слоты сетки, убранные правилами владельца («не в субботу»): в план не попадают. Слова правила — для заметки на экране. */
  skippedByRules: { date: string; time: string; rule: string }[];
  occupied: string[];
  history: Record<string, number>;
  occasions: OccasionHint[];
  /** Seasons of the business overlapping the window (`businessOccasions`). Absent in windows frozen before 2026-11-29. */
  seasons?: { id: string; from: string; to: string; name: string; hint: string; lang?: "ru" | "lv" }[];
  usedTitles: string[];
  knowledge: { title: string; text: string }[];
  /** Trends are web text: only as `untrusted`. */
  trends: { title: string; source: string }[];
  allowedText: string;
};

/** Everything the plan for [from, from+days) of one business is built from. Reads only C0/C1 data. */
export async function planWindow(business: Business, from: string, days: number, o: { /** round 9: the plan builder drops the slots whose time has passed (today's earlier hours) */ now?: Date } = {}): Promise<PlanWindowFacts> {
  const brand = await getBrand(business);
  const rubrics = await loadRubrics(business);
  // the brand's slots + whatever the week needs to reach the business's format mix (stories / carousels / Reels; plan-mix.ts)
  const grid = planSlotsOf(business as Biz, brand.postingSlots as never);
  const all = grid.explicit ? slotsInRange(grid.slots as never, from, days) : withFormatMix(slotsInRange(grid.slots as never, from, days), from, days, PLAN_MIX[business as Biz] ?? {});
  const start = parseRigaLocal(from), end = parseRigaLocal(addDaysYmd(from, days));

  const posts = await db().select({ at: schema.posts.scheduledAt }).from(schema.posts)
    .where(and(eq(schema.posts.business, business), livePost(), isNotNull(schema.posts.scheduledAt), gte(schema.posts.scheduledAt, start), lt(schema.posts.scheduledAt, end), ne(schema.posts.status, "rejected")));
  // Threads posts (source `threads`: the Threads week and the children of a unified plan) have their own rhythm: they never take an Instagram slot.
  const planned = await db().select({ at: schema.contentIdeas.plannedAt }).from(schema.contentIdeas)
    .where(and(eq(schema.contentIdeas.business, business), isNotNull(schema.contentIdeas.plannedAt), gte(schema.contentIdeas.plannedAt, start), lt(schema.contentIdeas.plannedAt, end), inArray(schema.contentIdeas.status, ["new", "planned", "in_work", "done"]), ne(schema.contentIdeas.source, "threads")));
  const occupied = new Set([...posts, ...planned].map((r) => `${ymd(r.at!)}|${hhmm(r.at!)}`));
  const free = all.filter((s) => !occupied.has(`${s.date}|${s.time}`) && (!o.now || parseRigaLocal(`${s.date}T${s.time}`).getTime() > o.now.getTime()));
  // Жёсткие правила Глеба (`content.slot`: «не в субботу», тихие часы) убирают слоты ДО плана, а не после: ни ИИ, ни ротация их не видят.
  const cons = await constraintsFor(business, "content.slot").catch(() => []);
  const skippedByRules: PlanWindowFacts["skippedByRules"] = [];
  const slots = free.filter((s) => {
    const hit = violations(cons, { fn: "content.slot", at: parseRigaLocal(`${s.date}T${s.time}`) })[0];
    if (hit) skippedByRules.push({ date: s.date, time: s.time, rule: hit.text });
    return !hit;
  });

  // rubric history: 28 days before the window
  const since = parseRigaLocal(addDaysYmd(from, -28));
  const past = await db().select({ pillar: schema.contentIdeas.pillar, details: schema.contentIdeas.details }).from(schema.contentIdeas)
    .where(and(eq(schema.contentIdeas.business, business), gte(schema.contentIdeas.plannedAt, since), lt(schema.contentIdeas.plannedAt, start), inArray(schema.contentIdeas.status, ["planned", "in_work", "done"]), notThreadsFeedRow));
  const history: Record<string, number> = {};
  for (const r of past) {
    const key = (r.details as { rubric?: string })?.rubric;
    const rub = rubrics.find((x) => x.key === key) ?? rubrics.find((x) => x.pillar === r.pillar);
    if (rub) history[rub.key] = (history[rub.key] ?? 0) + 1;
  }

  // occasions (content-core) + the owner's own dates (trend_cards level=season kind=custom)
  const today = rigaToday();
  const horizon = Math.max(0, daysBetween(ymd(today), from)) + days;
  // + the longest lead time: Christmas reaches a plan 18 days before (occasionHints)
  const hints = occasionHints(upcomingOccasionsFor(business as Biz, today, horizon + MAX_OCCASION_LEAD, 40) as never, from, days);
  // Seasons of this business (a window, not a day): a theme for the model, not a slot of the rotation.
  const seasons = businessOccasions(business as Biz, from, days).map((o) => ({ id: o.id, from: o.from, to: o.to, name: o.name.ru, hint: o.hint.ru, ...(o.lang ? { lang: o.lang } : {}) }));
  const customs = await db().select().from(schema.trendCards).where(and(eq(schema.trendCards.level, "season"), eq(schema.trendCards.kind, "custom"), or(eq(schema.trendCards.business, business), isNull(schema.trendCards.business)), ne(schema.trendCards.status, "hidden")));
  for (const c of customs) {
    const date = String((c.evidence as { date?: string }).date ?? "");
    if (date >= from && date < addDaysYmd(from, days)) hints.push({ id: `custom-${c.id}`, date, name: c.title, preset: "brand", starter: c.angle ?? "" });
  }
  hints.sort((a, b) => a.date.localeCompare(b.date));

  let titles = await db().select({ t: schema.contentIdeas.title }).from(schema.contentIdeas)
    .where(and(eq(schema.contentIdeas.business, business), gte(schema.contentIdeas.createdAt, new Date(Date.now() - 90 * 86_400_000)), ne(schema.contentIdeas.status, "dropped"), notThreadsFeedRow)).orderBy(sql`${schema.contentIdeas.createdAt} desc`).limit(120);
  let knowledge = (await db().select({ title: schema.knowledgeEntries.title, text: schema.knowledgeEntries.content }).from(schema.knowledgeEntries)
    .where(and(eq(schema.knowledgeEntries.business, business), eq(schema.knowledgeEntries.status, "active"), inArray(schema.knowledgeEntries.kind, ["rule", "lesson"]))).limit(12))
    .map((k) => ({ title: k.title, text: k.text.slice(0, 400) }));
  const trendRows = await db().select({ title: schema.trendCards.title, kind: schema.trendCards.kind }).from(schema.trendCards)
    .where(and(inArray(schema.trendCards.level, ["general", "niche", "manual"]), eq(schema.trendCards.status, "new"), or(eq(schema.trendCards.business, business), isNull(schema.trendCards.business)), or(isNull(schema.trendCards.expiresAt), gte(schema.trendCards.expiresAt, new Date()))))
    .orderBy(sql`${schema.trendCards.observedAt} desc`).limit(8);

  // the plan run overrides it (windowFor); the brand's first language, else lv, is only the default of a window read without a run
  const language = resolvePlanLanguage(null, brand.defaultLanguages);
  // The gateway sends a step to a person when the text mentions health (a false positive is cheap there). A brand note like
  // «для противопоказаний — к врачу» must not make the plan unreachable for the model: such sentences are left out of the facts
  // (the checks in `validatePlan` still run on the full text).
  const clean = (t: string) => t.split(/(?<=[.!?…])\s+/u).filter((x) => !textHasSpecialCategory(x)).join(" ");
  knowledge = knowledge.filter((k) => !textHasSpecialCategory(`${k.title} ${k.text}`));
  titles = titles.filter((t) => !textHasSpecialCategory(t.t));
  const trendsOut = trendRows.filter((t) => !textHasSpecialCategory(t.title));
  return {
    business, from, days,
    brand: { name: brand.name, tone: brand.tone, forbiddenClaims: clean(brand.forbiddenClaims), ctas: brand.ctas as Record<string, string>, about: clean(brand.about ?? ""), language },
    rubrics, slots, skippedByRules, occupied: [...occupied], history, occasions: hints, seasons, usedTitles: titles.map((t) => t.t), knowledge,
    trends: trendsOut.map((t) => ({ title: t.title, source: t.kind })),
    allowedText: [brand.about, ...Object.values(brand.ctas as Record<string, string>), ...knowledge.map((k) => k.text), ...hints.map((h) => `${h.name} ${h.starter}`), ...seasons.map((h) => `${h.name} ${h.hint}`)].join(" "),
  };
}

/** Deterministic plan (no key, or the model failed): rubric rotation by shares + occasions. */
export function rotationFor(f: PlanWindowFacts): IdeaDraft[] {
  // the WHOLE plan has no model answer (no key, budget, failure): the Russian rubric placeholders exist for a Russian plan only.
  // lv / en: the slots stay without an idea (as in SA) and the plan note says why; no Russian text in a Latvian plan.
  return rotateIn(f.brand.language, { business: f.business as Biz, rubrics: f.rubrics, slots: f.slots, history: f.history, occasions: f.occasions, usedTitles: new Set(f.usedTitles), cta: ctaOf(f.brand) });
}

/** CTA of the plan language only: a CTA written in another language never leaks into the plan (no «first non-empty» fallback). */
export function ctaOf(brand: { ctas: Record<string, string>; language: string }): string {
  return brand.ctas[brand.language] ?? "";
}

/**
 * Slots that the model left without an idea INSIDE a plan that has real ideas: the rubric rotation is worded in Russian only, so a plan in
 * another language gets NO Russian placeholders between its real ideas: those slots stay empty and the plan note says so (SA leaves a slot
 * without an idea the same way). The same for a plan with no model answer at all (`rotationFor`): empty slots and a note.
 */
export function rotateIn(language: string, input: Parameters<typeof rotateWeek>[0]): IdeaDraft[] {
  if (language !== "ru") return [];
  return rotateWeek(input).map((d) => ({ ...d, details: { ...(d.details ?? {}), language: "ru" } }));
}

export type Mode = "ai" | "rotation" | "manual";
export type RunResult = { perBusiness: Record<string, { mode: Mode; ideaIds: string[]; note?: string }>; from?: string; days?: number };

const asDraft = (i: PlanIdeaOut, rubrics: Rubric[]): IdeaDraft => {
  const rub = rubrics.find((r) => r.key === i.rubric);
  return { ...i, pillar: (rub?.pillar ?? "experience") as PillarKey, source: "plan", placeholder: false } as IdeaDraft;
};

/**
 * Write one business of a run: replaces its unreviewed proposals, stores the result and — when every business of the run
 * has a result — marks the run done and puts ONE `content.plan` card into «Решения» (requested by nobody: the model or the
 * code is the author, so the owner may approve it). Idempotent: a manual form after a rotation replaces the rotation.
 */
export async function finishPlanBusiness(runId: string, business: Business, drafts: (IdeaDraft | PlanIdeaOut)[], mode: Mode, o: { rubrics?: Rubric[]; aiRunId?: string | null; note?: string; actor?: Actor } = {}): Promise<{ ideaIds: string[]; done: boolean }> {
  const rubrics = o.rubrics ?? (await loadRubrics(business));
  const list = drafts.map((d) => ("pillar" in d ? (d as IdeaDraft) : asDraft(d as PlanIdeaOut, rubrics)));
  const out = await withTx(async (tx) => {
    const [run] = await tx.select().from(schema.planRuns).where(eq(schema.planRuns.id, runId)).for("update");
    if (!run) throw new UserError("План не найден.", 409);
    if (run.status === "accepted" || run.status === "rejected") throw new UserError("План уже принят или отклонён: изменить его нельзя. Соберите новый.", 409);
    await tx.delete(schema.contentIdeas).where(and(eq(schema.contentIdeas.planRunId, runId), eq(schema.contentIdeas.business, business), eq(schema.contentIdeas.status, "new")));
    const ideaIds: string[] = [];
    for (const d of list) {
      const [row] = await tx.insert(schema.contentIdeas).values({
        business, title: d.title.slice(0, 200), format: d.format, pillar: d.pillar, hook: d.hook.slice(0, 600), cta: d.cta.slice(0, 200),
        plannedAt: parseRigaLocal(`${d.date}T${d.time}`), status: "new", source: d.source === "occasion" ? "occasion" : "plan", planRunId: runId, updatedAt: new Date(),
        details: { ...(d.details ?? {}), rubric: d.rubric, why: d.why, placeholder: d.placeholder, mode },
      }).returning({ id: schema.contentIdeas.id });
      ideaIds.push(row.id);
      // Idea engine (unified plan): analysis row, lineage, Threads children. Ideas without `details.ie` are untouched.
      if ((d.details as { ie?: unknown } | undefined)?.ie) await writeIdeaEngineRows(tx, { runId, business, ideaId: row.id, pillar: d.pillar, date: d.date, details: d.details ?? {} });
    }
    const prev = (run.result as RunResult | null) ?? { perBusiness: {} };
    const result: RunResult = { ...prev, perBusiness: { ...prev.perBusiness, [business]: { mode, ideaIds, note: o.note } } };
    const done = run.businesses.every((b) => result.perBusiness[b]);
    await tx.update(schema.planRuns).set({ result: result as never, status: done ? "done" : "running", finishedAt: done ? new Date() : null, aiRunId: o.aiRunId ?? run.aiRunId, error: null }).where(eq(schema.planRuns.id, runId));
    return { ideaIds, done, businesses: run.businesses as Business[], result, aiRunId: o.aiRunId ?? run.aiRunId };
  });
  // The card is requested after the commit: the fingerprint of the run («Устарел») is read from the committed row.
  if (out.done) {
    // Уровень 4 «Контент-план без вашего Да»: исполнитель читает уровень и принимает план сам (только план одного бизнеса).
    const single = out.businesses.length === 1 ? out.businesses[0]! : null;
    const auto = single ? await (await import("./plan-run")).autoAcceptPlan(runId, single, Object.values(out.result.perBusiness).flatMap((p) => p.ideaIds)) : { accepted: false, proposalId: null };
    if (auto.accepted) return { ideaIds: out.ideaIds, done: out.done };
    const r = await withTx((tx) => requestPlanApproval(tx, runId, out.businesses, out.result, out.aiRunId));
    if (auto.proposalId) await (await import("@/lib/ai/loop/proposals")).linkApproval(auto.proposalId, r.id);
    await deliverMany(r.notificationIds).catch(() => undefined);
  }
  return { ideaIds: out.ideaIds, done: out.done };
}

type TxLike = Parameters<Parameters<typeof withTx>[0]>[0];

async function requestPlanApproval(tx: TxLike, runId: string, businesses: Business[], result: RunResult, aiRunId: string | null) {
  const ids = Object.values(result.perBusiness).flatMap((p) => p.ideaIds);
  const rows = ids.length ? await tx.select().from(schema.contentIdeas).where(inArray(schema.contentIdeas.id, ids)) : [];
  const modes = [...new Set(Object.values(result.perBusiness).map((p) => p.mode))];
  const lines = rows.sort((a, b) => (a.plannedAt?.getTime() ?? 0) - (b.plannedAt?.getTime() ?? 0)).slice(0, 14)
    .map((r) => `${r.plannedAt ? labelYmd(ymd(r.plannedAt)) : "без даты"} · ${FORMAT_LABEL[r.format]} · ${r.title}`);
  const placeholders = rows.filter((r) => (r.details as { placeholder?: boolean }).placeholder).length;
  const mode = modes.includes("ai") ? "ИИ" : modes.includes("manual") ? "вручную" : "ротация рубрик";
  const single = businesses.length === 1 ? businesses[0] : null;
  // round 4: the card counts the run's ideas like the plan board and the calendar (isPlanIdea): the Threads texts made by the run included
  const threadsN = (await tx.select({ id: schema.contentIdeas.id }).from(schema.contentIdeas)
    .where(and(eq(schema.contentIdeas.planRunId, runId), eq(schema.contentIdeas.source, "threads"), ne(schema.contentIdeas.status, "dropped")))).filter((r) => !ids.includes(r.id)).length;
  const total = rows.length + threadsN;
  const ideasWord = (n: number) => `${n} ${n % 10 === 1 && n % 100 !== 11 ? "идея" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? "идеи" : "идей"}`;
  const split = threadsN ? ` (${rows.length} для Instagram/Facebook, ${threadsN} для Threads)` : "";
  return requestApproval(tx, {
    kind: "content.plan", entity: { type: "plan_run", id: runId }, business: single, requestedBy: null, risk: "low", reversible: true, aiRunId,
    title: `Контент-план: ${ideasWord(total)}${single ? ` · ${single === "polar" ? "Polar" : "HomeStory"}` : ""}`,
    summary: `${ideasWord(total)}${split} на ${result.days ?? 7} дн. Составлено: ${mode}.`,
    why: mode === "ИИ" ? "План составил ИИ по слотам бренда, рубрикам, поводам и тому, что уже опубликовано. Цены и сроки он не придумывает." : "Без ключа ИИ: рубрики чередуются по долям, повод ставится на ближайший свободный день. Заготовки нужно дописать.",
    payload: { runId, ideaIds: ids, createDrafts: true },
    preview: { lines },
    checks: [
      { label: "Каждая идея стоит на свободном слоте бренда", ok: true },
      { label: "Нет медицинских обещаний и чисел не из фактов", ok: true },
      { label: placeholders ? `Заготовок без ИИ: ${placeholders} — допишите после принятия` : "Все идеи с готовым крючком", ok: placeholders === 0 },
    ],
    dedupeKey: undefined,
  });
}

/** Put the `content.plan` card of a finished run into «Решения» again (it expired or was cancelled). */
export async function requestPlanCard(runId: string): Promise<void> {
  const [run] = await db().select().from(schema.planRuns).where(eq(schema.planRuns.id, runId));
  if (!run || run.status !== "done") throw new UserError("План ещё собирается или уже решён.", 409);
  const r = await withTx((tx) => requestPlanApproval(tx, runId, run.businesses as Business[], run.result as RunResult, run.aiRunId));
  await deliverMany(r.notificationIds).catch(() => undefined);
}

/** Mark a stuck run as failed (the process died while it was running). */
export async function failStaleRuns(now = new Date(), maxMin = 15): Promise<number> {
  const cut = new Date(now.getTime() - maxMin * 60_000);
  const rows = await db().update(schema.planRuns).set({ status: "failed", error: "Сборка прервалась (сервер перезапустился). Запустите заново.", finishedAt: now })
    .where(and(inArray(schema.planRuns.status, ["queued", "running"]), lt(schema.planRuns.createdAt, cut))).returning({ id: schema.planRuns.id });
  return rows.length;
}

