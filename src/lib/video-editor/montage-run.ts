/**
 * SA MONTAGE-GENRES MG0/MG5 (server/montage-run.ts, montage-outcomes.ts, gen-leaders.ts montage part, idea-outcomes.ts measureMontageLinks;
 * copied 07.12, prisma → drizzle). One `montage_runs` row per auto-montage plan; the exported montage is matched to the brand's published
 * Reels (time + caption words) and proposed to the person for ONE tap; nothing is linked without them. Linked montages with a final
 * result move «Сила хука» and «Продающая сила» to the brand's own data (≥3) and give the plan the brand's montage leaders.
 * Panel adaptations: cost in euro cents; the lifts come from the panel's own `idea_outcomes` (liftTable per brand and Reels group);
 * leaders are computed on read with SA's selection rules instead of a daily table. Every write is best-effort: it never breaks a montage.
 */
import { and, desc, eq, gte, inArray, isNotNull, isNull, ne } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import type { ClaudeMontagePlan, MontageLeaderTraits } from "@/lib/montage/claude/plan";
import { proposeLinks, readCandidate, storedCandidate, type ReelCandidate, type StoredCandidate } from "@/lib/montage/link-match";
import { DATA_MIN_N, summarizeLifts, type MontageBrandData } from "@/lib/montage/outcome-scores";
import { liftTable } from "@/lib/content/ie/outcomes";

export type RunUsage = Record<string, number>;
export type RunFeatures = Record<string, number | string | boolean>;
const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0);
const rounded = (value: number) => Math.round(value * 100) / 100;
const identifier = /^[a-z0-9_-]{1,24}$/u;
const failed = (where: string, error: unknown) => console.error(`[montage-run] ${where} failed`, error instanceof Error ? error.name : typeof error);

// MG5 switches: on by default as SA prod (MONTAGE_LINK=1, MONTAGE_LEADERS=1); «0» turns each off.
export const montageLinkEnabled = (env: NodeJS.ProcessEnv = process.env) => env.MONTAGE_LINK?.trim() !== "0";
export const montageLeadersEnabled = (env: NodeJS.ProcessEnv = process.env) => env.MONTAGE_LEADERS?.trim() !== "0";

/** Plan-shape features (SA planFeatures): counts and seconds only. */
export function planFeatures(plan: ClaudeMontagePlan, input: { durationSec: number; wordCount: number; stillCount: number; speechSec?: number }, costCents = 0): RunFeatures {
  const cutSec = plan.cuts.reduce((sum, cut) => sum + Math.max(0, cut.endSec - cut.startSec), 0);
  const features: RunFeatures = {
    durationSec: rounded(input.durationSec), wordCount: count(input.wordCount), stillCount: count(input.stillCount),
    cuts: plan.cuts.length, cutSec: rounded(cutSec), animations: plan.animations.length, fullscreen: plan.animations.filter((a) => a.fullscreen).length,
    zooms: plan.zooms?.length ?? 0, keepPauses: plan.keepPauses?.length ?? 0, hiddenRanges: plan.captions.hiddenRanges.length, limits: plan.limits?.length ?? 0,
    autoRevisions: 0, manualRevisions: 0, planCostCents: rounded(Math.max(0, costCents)), reviseCostCents: 0,
  };
  if (input.speechSec !== undefined) features.speechRatio = input.durationSec > 0 ? rounded(Math.min(1, input.speechSec / input.durationSec)) : 0;
  if (plan.captions.look && identifier.test(plan.captions.look)) features.captionLook = plan.captions.look;
  if (plan.captions.group && identifier.test(plan.captions.group)) features.captionGroup = plan.captions.group;
  if (plan.beats?.hook?.pattern && identifier.test(plan.beats.hook.pattern)) features.hookPattern = plan.beats.hook.pattern;
  if (plan.beats?.hook) { features.hookStartSec = rounded(plan.beats.hook.startSec); features.hookEndSec = rounded(plan.beats.hook.endSec); features.hookBurnedIn = plan.beats.hook.burnedIn === true; }
  return features;
}

/** Only these keys can be added from the browser at export time (numbers only, bounded). */
export const EXPORT_FEATURE_KEYS = ["outputSec", "cuts", "animations", "zooms", "captionCards"] as const;
export const finalFeatures = (raw: unknown): RunFeatures => {
  const out: RunFeatures = {};
  if (!raw || typeof raw !== "object") return out;
  for (const key of EXPORT_FEATURE_KEYS) {
    const value = (raw as Record<string, unknown>)[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0 && value < 100_000) out[`final${key[0].toUpperCase()}${key.slice(1)}`] = rounded(value);
  }
  return out;
};

export type RecordRunInput = { planId: string; business: Business; projectId: string; userId?: string | null; genre?: string; genreSource?: "auto" | "confirmed" | "changed" | "reference"; genreConfidence?: number | null; planVersion: string; reference?: Record<string, unknown> | null; features: RunFeatures; costCents: number };
export async function recordMontageRun(input: RecordRunInput): Promise<boolean> {
  try {
    const genre = input.genre && identifier.test(input.genre) ? input.genre : "unknown";
    await db().insert(schema.montageRuns).values({
      planId: input.planId, business: input.business, projectId: input.projectId, userId: input.userId ?? null, genre, genreSource: input.genreSource ?? "auto",
      genreConfidence: input.genreConfidence ?? null, planVersion: input.planVersion, reference: input.reference ?? null, features: input.features,
      scores: { hasData: false, basis: "none" }, costCents: Math.max(0, input.costCents), revisions: 0,
    });
    return true;
  } catch (error) { failed("create", error); return false; }
}

/** Adds one revision (cost) to the plan's row; a plan without a row (older plan, other business) is ignored. */
export async function recordMontageRevision(input: { planId: string; business: Business; costCents: number; manual: boolean }): Promise<boolean> {
  try {
    const R = schema.montageRuns;
    const [row] = await db().select().from(R).where(eq(R.planId, input.planId)).limit(1);
    if (!row || row.business !== input.business) return false;
    const f = row.features ?? {};
    const add = (key: string, by: number) => ({ [key]: rounded((typeof f[key] === "number" ? (f[key] as number) : 0) + by) });
    await db().update(R).set({
      revisions: row.revisions + 1, costCents: row.costCents + Math.max(0, input.costCents),
      features: { ...f, ...add(input.manual ? "manualRevisions" : "autoRevisions", 1), ...add("reviseCostCents", Math.max(0, input.costCents)) },
    }).where(eq(R.planId, input.planId));
    return true;
  } catch (error) { failed("revise", error); return false; }
}

/** MG4 scores shown at export, as numbers. */
export type RunScores = { hook: number | null; tempo: number | null; sell: number | null; judge: boolean; tips: number; warnings: number; hookData?: boolean; sellData?: boolean };
/** MG5: which scales may exceed 70 — decided by the SERVER from the business's linked results, never by what the browser claims. Tempo never can. */
export type DataAllowed = { hook: boolean; sell: boolean };
export const scoresRecord = (scores: RunScores, allowed: DataAllowed = { hook: false, sell: false }) => {
  const hookData = Boolean(scores.hookData && allowed.hook), sellData = Boolean(scores.sellData && allowed.sell);
  const bound = (v: number | null, data = false) => (v === null ? null : Math.min(data ? 100 : 70, Math.max(0, Math.round(v / 5) * 5)));
  return { hasData: hookData || sellData, basis: hookData || sellData ? "own-results" : scores.judge ? "rules+judge" : "rules", version: "montageScoreV1", hook: bound(scores.hook, hookData), tempo: bound(scores.tempo), sell: bound(scores.sell, sellData), hookData, sellData, tips: scores.tips, warnings: scores.warnings };
};

export async function recordMontageExport(input: { planId: string; business: Business; exportSec?: number; final?: unknown; scores?: RunScores; wordSig?: number[] }, now = new Date()): Promise<boolean> {
  try {
    const R = schema.montageRuns;
    const [row] = await db().select().from(R).where(eq(R.planId, input.planId)).limit(1);
    if (!row || row.business !== input.business) return false;
    const exportSec = typeof input.exportSec === "number" && Number.isFinite(input.exportSec) && input.exportSec >= 0 && input.exportSec < 36_000 ? rounded(input.exportSec) : null;
    let dataAllowed: DataAllowed = { hook: false, sell: false };
    if (input.scores?.hookData || input.scores?.sellData) { const data = await readMontageBrandData(input.business); const ok = Boolean(data.genres[row.genre] ?? data.all); dataAllowed = { hook: ok, sell: ok }; }
    await db().update(R).set({
      exportedAt: now, exportSec, features: { ...(row.features ?? {}), ...finalFeatures(input.final) },
      ...(input.scores ? { scores: scoresRecord(input.scores, dataAllowed) } : {}),
      ...(input.wordSig?.length ? { wordSig: input.wordSig.filter((n) => Number.isInteger(n) && n >= 0 && n <= 0xfffff).slice(0, 60) } : {}),
    }).where(eq(R.planId, input.planId));
    return true;
  } catch (error) { failed("export", error); return false; }
}

/** Shrunk lift of every final Reels result of the business against its own Reels (the panel's idea_outcomes). */
async function reelLifts(business: Business): Promise<Map<string, number>> {
  const O = schema.ideaOutcomes;
  const rows = await db().select().from(O).where(and(eq(O.business, business), eq(O.network, "instagram"), eq(O.format, "reel"), eq(O.windowKind, "final")));
  const table = liftTable(rows.map((r) => ({ outcomeId: r.remoteId, engagement: r.engagement, exposure: r.exposure })));
  return new Map([...table.lifts].map(([remoteId, v]) => [remoteId, v.liftShrunk]));
}

/** Per genre and for the whole business: linked montages with a final measurement and their lift (SA readMontageBrandData). Never throws. */
export async function readMontageBrandData(business: Business): Promise<MontageBrandData> {
  try {
    const R = schema.montageRuns;
    const runs = await db().select({ genre: R.genre, remoteId: R.remoteId }).from(R).where(and(eq(R.business, business), isNotNull(R.remoteId))).limit(500);
    if (!runs.length) return { all: null, genres: {} };
    const lifts = await reelLifts(business);
    return summarizeLifts(runs.flatMap((run) => (lifts.has(run.remoteId!) ? [{ genre: run.genre, lift: lifts.get(run.remoteId!)! }] : [])));
  } catch { return { all: null, genres: {} }; }
}

// ---- leaders (SA gen-leaders.ts montage part, word for word)
export const MONTAGE_MIN_MEASURED = 3;
export const MONTAGE_MIN_LIFT = 1.5;
export const MONTAGE_TOP_SHARE = 0.2;
const KEEP = 5;
const round2 = (v: number) => Math.round(v * 100) / 100;
const featureText = (f: Record<string, unknown>, key: string) => { const v = f[key]; return typeof v === "string" && /^[a-z0-9_-]{1,24}$/iu.test(v) ? v : null; };
const featureNum = (f: Record<string, unknown>, key: string) => { const v = f[key]; return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null; };
export function montageTraits(genre: string, featuresRaw: unknown): Record<string, string | number> {
  const f = featuresRaw && typeof featuresRaw === "object" && !Array.isArray(featuresRaw) ? (featuresRaw as Record<string, unknown>) : {};
  const out: Record<string, string | number> = {};
  if (/^[a-z0-9_]{1,24}$/u.test(genre) && genre !== "unknown") out.genre = genre;
  const hook = featureText(f, "hookPattern"); if (hook) out.hook = hook;
  const look = featureText(f, "captionLook"); if (look) out.captions = look;
  const length = featureNum(f, "finalOutputSec") ?? featureNum(f, "durationSec");
  const animations = featureNum(f, "finalAnimations") ?? featureNum(f, "animations");
  if (animations !== null) out.animations = Math.round(animations);
  if (length !== null && length > 0) {
    out.lengthSec = Math.round(length);
    const events = (featureNum(f, "finalCuts") ?? featureNum(f, "cuts") ?? 0) + (animations ?? 0) + (featureNum(f, "finalZooms") ?? featureNum(f, "zooms") ?? 0);
    const rate = events / length;
    out.pace = rate >= 0.35 ? "fast" : rate >= 0.15 ? "medium" : "calm";
  }
  return out;
}
export type MontageRunRow = { planId: string; genre: string; lift: number; features: unknown };
export function montageCandidates(rows: readonly MontageRunRow[], groupLifts: readonly number[]) {
  if (rows.length < MONTAGE_MIN_MEASURED) return [];
  const sorted = [...groupLifts].filter(Number.isFinite).sort((a, b) => b - a);
  const cut = sorted.length ? sorted[Math.max(1, Math.ceil(sorted.length * MONTAGE_TOP_SHARE)) - 1] : Infinity;
  return rows.filter((row) => Number.isFinite(row.lift) && row.lift >= MONTAGE_MIN_LIFT && row.lift >= cut)
    .sort((a, b) => b.lift - a.lift || a.planId.localeCompare(b.planId))
    .map((row) => ({ subjectId: row.planId, lift: round2(row.lift), reasons: { measured: rows.length, ...montageTraits(row.genre, row.features) } })).slice(0, KEEP);
}
async function leadersOf(business: Business) {
  const R = schema.montageRuns;
  const runs = await db().select({ planId: R.planId, genre: R.genre, remoteId: R.remoteId, features: R.features }).from(R).where(and(eq(R.business, business), isNotNull(R.remoteId))).limit(500);
  if (!runs.length) return [];
  const lifts = await reelLifts(business);
  return montageCandidates(runs.flatMap((run) => (lifts.has(run.remoteId!) ? [{ planId: run.planId, genre: run.genre, lift: lifts.get(run.remoteId!)!, features: run.features }] : [])), [...lifts.values()]);
}
/** Up to three leaders of the business as sanitized traits (SA readMontageLeaderTraits). Never throws. */
export async function readMontageLeaderTraits(business: Business): Promise<MontageLeaderTraits[]> {
  try {
    const keep = (key: string, v: unknown) => (["genre", "hook", "captions", "pace"].includes(key) && typeof v === "string" && /^[a-z0-9_]{1,24}$/u.test(v)) || (["animations", "lengthSec"].includes(key) && typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 10_000);
    return (await leadersOf(business)).slice(0, 3).map((l) => Object.fromEntries(Object.entries(l.reasons).filter(([k, v]) => keep(k, v))) as MontageLeaderTraits).filter((x) => Object.keys(x).length > 0);
  } catch { return []; }
}

// ---- the board: proposed Reels (one tap), linked ones with their numbers, leaders (SA readMontageBoard)
export type BoardCandidate = { planId: string; genre: string; exportedAt: string; candidate: StoredCandidate };
export type BoardLinked = { planId: string; genre: string; publishedAt: string | null; window: "early" | "final" | null; likes: number | null; comments: number | null; lift: number | null };
export type MontageBoardDto = { business: Business; candidates: BoardCandidate[]; linked: BoardLinked[]; waiting: number; data: { measured: number; needed: number; unlocked: boolean }; leaders: Array<{ id: string; lift: number; reasons: Record<string, string | number> }> };
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);

export async function readMontageBoard(business: Business): Promise<MontageBoardDto> {
  const R = schema.montageRuns, O = schema.ideaOutcomes;
  const runs = await db().select().from(R).where(and(eq(R.business, business), isNotNull(R.exportedAt))).orderBy(desc(R.exportedAt)).limit(60);
  const linkedRuns = runs.filter((run) => run.remoteId);
  const outcomes = linkedRuns.length ? await db().select().from(O).where(and(eq(O.business, business), eq(O.format, "reel"), inArray(O.remoteId, linkedRuns.map((r) => r.remoteId!)))).orderBy(desc(O.measuredAt)) : [];
  const lifts = linkedRuns.length ? await reelLifts(business) : new Map<string, number>();
  const latest = new Map<string, (typeof outcomes)[number]>();
  for (const row of outcomes) { const have = latest.get(row.remoteId); if (!have || (row.windowKind === "final" && have.windowKind !== "final")) latest.set(row.remoteId, row); }
  const candidates: BoardCandidate[] = runs.flatMap((run) => { const c = readCandidate(run.linkCandidate); return !run.remoteId && c && run.exportedAt ? [{ planId: run.planId, genre: run.genre, exportedAt: run.exportedAt.toISOString(), candidate: c }] : []; });
  const linked: BoardLinked[] = linkedRuns.slice(0, 12).map((run) => {
    const row = latest.get(run.remoteId!), m = (row?.metrics ?? {}) as Record<string, unknown>;
    const lift = row?.windowKind === "final" ? lifts.get(run.remoteId!) : undefined;
    return { planId: run.planId, genre: run.genre, publishedAt: run.remotePublishedAt?.toISOString() ?? null, window: row ? (row.windowKind === "final" ? "final" : "early") : null, likes: num(m.likes), comments: num(m.comments), lift: lift === undefined ? null : round2(lift) };
  });
  const measured = linkedRuns.filter((run) => latest.get(run.remoteId!)?.windowKind === "final" && lifts.has(run.remoteId!)).length;
  const leaders = (await leadersOf(business).catch(() => [])).slice(0, 3).map((l) => ({ id: l.subjectId, lift: l.lift, reasons: l.reasons }));
  return { business, candidates, linked, waiting: runs.filter((run) => !run.remoteId && !readCandidate(run.linkCandidate)).length, data: { measured, needed: Math.max(0, DATA_MIN_N - measured), unlocked: measured >= DATA_MIN_N }, leaders };
}

export type LinkResult = "linked" | "declined" | "stale" | "taken" | "unknown";
/** The person's one tap (SA decideMontageLink). Only our database changes. */
export async function decideMontageLink(input: { planId: string; business: Business; remoteId: string; decision: "yes" | "no" }, now = new Date()): Promise<LinkResult> {
  const R = schema.montageRuns;
  const [row] = await db().select().from(R).where(eq(R.planId, input.planId)).limit(1);
  if (!row || row.business !== input.business) return "unknown";
  const candidate = readCandidate(row.linkCandidate);
  if (row.remoteId || !candidate || candidate.remoteId !== input.remoteId) return "stale";
  if (input.decision === "no") {
    await db().update(R).set({ linkCandidate: null, linkDeclined: [...new Set([...(row.linkDeclined ?? []), candidate.remoteId])].slice(-20) }).where(eq(R.planId, input.planId));
    return "declined";
  }
  const [other] = await db().select({ planId: R.planId }).from(R).where(and(eq(R.business, input.business), eq(R.remoteId, candidate.remoteId), ne(R.planId, input.planId))).limit(1);
  if (other) { await db().update(R).set({ linkCandidate: null }).where(eq(R.planId, input.planId)); return "taken"; }
  await db().update(R).set({ remoteId: candidate.remoteId, linkedAt: now, remotePublishedAt: new Date(candidate.publishedAt), linkCandidate: null }).where(eq(R.planId, input.planId));
  return "linked";
}

/**
 * SA measureMontageLinks step 1 (the baseline and the measuring are the panel's own hourly idea-outcomes): for every business with exported,
 * unlinked montages of the last 90 days, the best one-to-one Reels proposal is stored in `link_candidate` for the person to confirm.
 * Reads the synced `media_insights` only — no call to Meta here.
 */
export async function proposeMontageLinks(now = new Date()): Promise<{ proposed: number }> {
  if (!montageLinkEnabled()) return { proposed: 0 };
  const R = schema.montageRuns, I = schema.mediaInsights;
  const since = new Date(now.getTime() - 90 * 86_400_000);
  const open = await db().select().from(R).where(and(isNotNull(R.exportedAt), gte(R.exportedAt, since), isNull(R.remoteId), isNull(R.linkCandidate)));
  let proposed = 0;
  for (const business of [...new Set(open.map((r) => r.business))]) {
    const runs = open.filter((r) => r.business === business);
    const media = await db().select().from(I).where(and(eq(I.business, business), eq(I.channel, "instagram"), isNotNull(I.postedAt), gte(I.postedAt, since)));
    const taken = new Set((await db().select({ id: R.remoteId }).from(R).where(and(eq(R.business, business), isNotNull(R.remoteId)))).map((r) => r.id!));
    const reels: ReelCandidate[] = media.map((m) => ({ id: m.igMediaId, permalink: m.permalink, thumbnailUrl: m.thumbnailUrl, timestamp: m.postedAt!, caption: m.caption, productType: m.mediaType, mediaType: m.mediaType }));
    for (const p of proposeLinks(runs.map((r) => ({ planId: r.planId, exportedAt: r.exportedAt!, wordSig: r.wordSig ?? [], declined: r.linkDeclined ?? [] })), reels, taken)) {
      const rows = await db().update(R).set({ linkCandidate: storedCandidate(p), linkCheckedAt: now }).where(and(eq(R.planId, p.planId), isNull(R.remoteId), isNull(R.linkCandidate))).returning({ id: R.id });
      proposed += rows.length;
    }
    await db().update(R).set({ linkCheckedAt: now }).where(inArray(R.planId, runs.map((r) => r.planId)));
  }
  return { proposed };
}
