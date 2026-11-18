/**
 * Креативная аналитика (M3-8, MARKETING-PLAN J.4, `09` §5.5–5.6). Pure functions over per-creative totals + a loader:
 *   - срезы тегов (angle × hook_type × character × lang): a value is compared ONLY when it has ≥ 3 creatives with ≥ 1 000 impressions each;
 *     metric = median of the value / median of the account; confounding (every creative of the value has the same angle) → «мало данных»;
 *   - усталость: creatives older than 14 days with frequency ≥ threshold and CTR down ≥ 30 % from their peak week;
 *   - gap пула: angles of the business without an active creative → the shots that would feed them.
 * Money fields are separate so a role without money gets the same analytics without euros (SMM, `ads.smm_creative`).
 */
import { and, eq, gte, inArray, isNull, lte } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { ANGLES, ANGLE_SHOTS } from "./catalog";

export type CreativeInput = {
  adId: string; adName: string; campaignId: string | null; active: boolean; firstDay: string | null; ageDays: number;
  linked: boolean; tags: { angle: string | null; hookType: string | null; character: string | null; langText: string | null; format: string | null } | null;
  impressions: number; clicks: number; spendCents: number; leads: number; video3s: number; thruplay: number; frequency: number | null;
  /** CTR of the best 7 days and of the last 7 days (fatigue). */
  ctrPeak: number | null; ctrLast7: number | null;
};

export const MIN_CREATIVES = 3;
export const MIN_IMPRESSIONS = 1000;
export const ctr = (c: Pick<CreativeInput, "clicks" | "impressions">) => (c.impressions > 0 ? c.clicks / c.impressions : 0);
export const hookRate = (c: Pick<CreativeInput, "video3s" | "impressions">) => (c.impressions > 0 && c.video3s > 0 ? c.video3s / c.impressions : null);
export const median = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

export type SliceDim = "angle" | "hookType" | "character" | "langText";
export type SliceRow = { dim: SliceDim; value: string; creatives: number; status: "enough" | "too_little_data" | "confounded"; ctrRatio: number | null; hookRatio: number | null; spendCents: number; note: string };

/** T1 slices. Pure. */
export function tagSlices(cs: CreativeInput[]): SliceRow[] {
  const eligible = cs.filter((c) => c.tags && c.impressions >= MIN_IMPRESSIONS);
  const accCtr = median(eligible.map(ctr));
  const accHook = median(eligible.map(hookRate).filter((x): x is number => x != null));
  const out: SliceRow[] = [];
  for (const dim of ["angle", "hookType", "character", "langText"] as SliceDim[]) {
    const groups = new Map<string, CreativeInput[]>();
    for (const c of cs) { const v = c.tags?.[dim]; if (v) groups.set(v, [...(groups.get(v) ?? []), c]); }
    for (const [value, all] of groups) {
      const ok = all.filter((c) => c.impressions >= MIN_IMPRESSIONS);
      const spendCents = all.reduce((s, c) => s + c.spendCents, 0);
      if (ok.length < MIN_CREATIVES) { out.push({ dim, value, creatives: ok.length, status: "too_little_data", ctrRatio: null, hookRatio: null, spendCents, note: `мало данных: нужно ≥ ${MIN_CREATIVES} креатива по ≥ ${MIN_IMPRESSIONS} показов, сейчас ${ok.length}` }); continue; }
      // confounding: all creatives with this value share one angle (or, for angles, one hook) → the effect cannot be told apart
      const other = dim === "angle" ? "hookType" : "angle";
      const others = new Set(ok.map((c) => c.tags?.[other] ?? "?"));
      if (others.size === 1) { out.push({ dim, value, creatives: ok.length, status: "confounded", ctrRatio: null, hookRatio: null, spendCents, note: `мало данных: все креативы с этим значением ещё и одного ${other === "angle" ? "угла" : "хука"} (${[...others][0]})` }); continue; }
      const m = median(ok.map(ctr)), h = median(ok.map(hookRate).filter((x): x is number => x != null));
      out.push({ dim, value, creatives: ok.length, status: "enough", ctrRatio: m != null && accCtr ? Math.round((m / accCtr) * 100) / 100 : null, hookRatio: h != null && accHook ? Math.round((h / accHook) * 100) / 100 : null, spendCents, note: "" });
    }
  }
  return out;
}

export type FatigueRow = { adId: string; adName: string; ageDays: number; frequency: number; ctrDropPct: number };
export function fatigue(cs: CreativeInput[], o: { minAgeDays?: number; freq?: number; dropPct?: number } = {}): FatigueRow[] {
  const minAge = o.minAgeDays ?? 14, f = o.freq ?? 3, d = o.dropPct ?? 30;
  return cs.filter((c) => c.active && c.ageDays > minAge && (c.frequency ?? 0) >= f && c.ctrPeak && c.ctrLast7 != null && (1 - c.ctrLast7 / c.ctrPeak) * 100 >= d)
    .map((c) => ({ adId: c.adId, adName: c.adName, ageDays: c.ageDays, frequency: Math.round((c.frequency ?? 0) * 10) / 10, ctrDropPct: Math.round((1 - (c.ctrLast7 ?? 0) / (c.ctrPeak ?? 1)) * 100) }));
}

export type GapRow = { angle: string; shots: string[] };
export function gaps(business: Business, cs: CreativeInput[]): GapRow[] {
  const used = new Set(cs.filter((c) => c.active && c.tags?.angle).map((c) => c.tags!.angle!));
  return (ANGLES[business] as readonly string[]).filter((a) => !used.has(a)).map((a) => ({ angle: a, shots: ANGLE_SHOTS[a] ?? [] }));
}

const dayAdd = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Per-ad totals of the last 28 days with links and tags (Meta ad level). */
export async function loadCreatives(business: Business, today: string): Promise<CreativeInput[]> {
  const from = dayAdd(today, -28), to = dayAdd(today, -1), last7 = dayAdd(today, -7);
  const ads = await db().select().from(schema.adsObjects).where(and(eq(schema.adsObjects.business, business), eq(schema.adsObjects.level, "ad"), isNull(schema.adsObjects.removedAt)));
  if (!ads.length) return [];
  const S = schema.adsStatsDaily;
  const rows = await db().select({ ad: S.objectExternalId, date: S.date, imp: S.impressions, clicks: S.clicks, spend: S.spendCents, leads: S.leads, v3: S.video3s, thru: S.videoThruplay, freq: S.frequency })
    .from(S).where(and(eq(S.business, business), eq(S.level, "ad"), gte(S.date, from), lte(S.date, to), inArray(S.objectExternalId, ads.map((a) => a.externalId))));
  const links = await db().select().from(schema.adCreativeLinks).where(inArray(schema.adCreativeLinks.adExternalId, ads.map((a) => a.externalId)));
  const tags = links.length ? await db().select().from(schema.creativeTags).where(inArray(schema.creativeTags.adCreativeLinkId, links.map((l) => l.id))) : [];
  return ads.map((a) => {
    const r = rows.filter((x) => x.ad === a.externalId);
    const link = links.find((l) => l.adExternalId === a.externalId && (l.linkSource !== "hash_match" || l.confirmedBy));
    const t = link ? tags.find((x) => x.adCreativeLinkId === link.id) : undefined;
    const sum = (k: "imp" | "clicks" | "spend" | "leads" | "v3" | "thru", xs = r) => xs.reduce((s, x) => s + Number(x[k] ?? 0), 0);
    const recent = r.filter((x) => x.date >= last7);
    const weeks = [0, 1, 2, 3].map((w) => r.filter((x) => x.date >= dayAdd(to, -(w + 1) * 7 + 1) && x.date <= dayAdd(to, -w * 7)));
    const wctr = weeks.map((w) => { const i = sum("imp", w); return i >= 300 ? sum("clicks", w) / i : null; }).filter((x): x is number => x != null);
    const first = r.map((x) => x.date).sort()[0] ?? null;
    const freqs = recent.map((x) => x.freq).filter((x): x is number => x != null);
    return {
      adId: a.externalId, adName: a.name, campaignId: a.campaignExternalId, active: (a.status ?? "").toUpperCase() === "ACTIVE", firstDay: first,
      ageDays: Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${a.firstSeenAt.toISOString().slice(0, 10)}T00:00:00Z`)) / 86_400_000),
      linked: !!link && !!t, tags: t ? { angle: t.angle, hookType: t.hookType, character: t.character, langText: t.langText, format: t.format } : null,
      impressions: sum("imp"), clicks: sum("clicks"), spendCents: sum("spend"), leads: sum("leads"), video3s: sum("v3"), thruplay: sum("thru"),
      frequency: freqs.length ? freqs.reduce((s, x) => s + x, 0) / freqs.length : null,
      ctrPeak: wctr.length ? Math.max(...wctr) : null, ctrLast7: (() => { const i = sum("imp", recent); return i > 0 ? sum("clicks", recent) / i : null; })(),
    };
  });
}

/** What a role sees: SMM (no `ads.read`) gets the same analytics without euros and leads cost. */
export function maskMoney<T extends { spendCents?: number }>(rows: T[], money: boolean): (Omit<T, "spendCents"> & { spendCents?: number })[] {
  return money ? rows : rows.map(({ spendCents: _s, ...r }) => r);
}

// ------------------------------------------------------------------ the «Креативы» view (server side, rights first)

export type CreativeView = { business: Business; money: boolean; slices: (Omit<SliceRow, "spendCents"> & { spendCents?: number })[]; fatigue: FatigueRow[]; gaps: GapRow[]; untagged: number; total: number };

/** Owner / manager: everything; SMM with `ads.smm_creative`: the same without euros; others: refused before any query. */
export async function creativeView(s: import("@/lib/auth").Session, business: Business, today: string): Promise<CreativeView> {
  const { can, assertCan } = await import("@/lib/auth/can");
  assertCan(s, "ads.creative.read", { business }, "Креативную аналитику видят владелец, менеджер и SMM (при включённом доступе).");
  const money = can(s, "ads.read", { business });
  const cs = await loadCreatives(business, today);
  return { business, money, slices: maskMoney(tagSlices(cs), money), fatigue: fatigue(cs), gaps: gaps(business, cs), untagged: cs.filter((c) => c.active && !c.linked).length, total: cs.length };
}
