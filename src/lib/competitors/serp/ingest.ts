/**
 * Snapshot → database (M5-2): `serp_snapshots` + `serp_items` with domains matched to competitors (and to us), then `kw_positions_daily`.
 * Idempotent per (keyword, day, slot). The raw answer goes to private object storage `serp/YYYY-MM/<id>.json` (90 days, `retention.ts`).
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business, SerpBlock } from "@/lib/db/schema";
import { putObject } from "@/lib/storage";
import { safeMessage } from "@/lib/integrations/redact";
import { matchBase } from "../domain";
import { competitorFor, ourDomains, type DomainMap } from "../store";
import type { SerpResult } from "./types";

export type SnapshotMeta = { business: Business; keywordId: string; day: string; slot: string; takenAt: Date; location: string; lang: string; device: string; provider: string };
export type StoreOutcome = { id: string; status: "ok" | "empty" | "failed"; skipped?: boolean; items: number };

const AD_BLOCKS: SerpBlock[] = ["ad_top", "ad_bottom"];
export const isAdBlock = (b: SerpBlock) => AD_BLOCKS.includes(b);

export async function storeSnapshot(m: SnapshotMeta, outcome: { result: SerpResult } | { error: unknown }, ctx: { competitors: DomainMap; ours: Set<string> }): Promise<StoreOutcome> {
  const S = schema.serpSnapshots;
  const [ex] = await db().select().from(S).where(and(eq(S.keywordId, m.keywordId), eq(S.day, m.day), eq(S.slot, m.slot)));
  if (ex && ex.status !== "failed") return { id: ex.id, status: ex.status, skipped: true, items: ex.adsCount };
  const failed = "error" in outcome;
  const result = failed ? null : outcome.result;
  const items = result?.items ?? [];
  const status: "ok" | "empty" | "failed" = failed ? "failed" : items.length ? "ok" : "empty";
  const base = {
    business: m.business, keywordId: m.keywordId, takenAt: m.takenAt, day: m.day, slot: m.slot, location: m.location, lang: m.lang, device: m.device, provider: m.provider,
    costMicros: result?.costMicros ?? 0, status, error: failed ? safeMessage(outcome.error).slice(0, 300) : null, adsCount: items.filter((i) => isAdBlock(i.block)).length,
  };
  const id = await db().transaction(async (tx) => {
    let sid: string;
    if (ex) { sid = ex.id; await tx.update(S).set(base).where(eq(S.id, sid)); await tx.delete(schema.serpItems).where(eq(schema.serpItems.snapshotId, sid)); }
    else { const [r] = await tx.insert(S).values(base).returning({ id: S.id }); sid = r.id; }
    if (items.length) {
      await tx.insert(schema.serpItems).values(items.map((it) => {
        const own = matchBase(it.domain, ctx.ours.keys()) !== null;
        return { snapshotId: sid, business: m.business, block: it.block, position: it.position, domain: it.domain, title: it.title, description: it.description, displayUrl: it.displayUrl, competitorId: own ? null : competitorFor(ctx.competitors, it.domain)?.id ?? null, isUs: own, day: m.day };
      }));
    }
    return sid;
  });
  if (result) {
    try {
      const key = `serp/${m.day.slice(0, 7)}/${id}.json`;
      await putObject(key, Buffer.from(JSON.stringify(result.raw)), "application/json");
      await db().update(S).set({ rawKey: key }).where(eq(S.id, id));
    } catch { /* the parsed rows are the record; a missing raw copy is not a failure of the snapshot */ }
  }
  return { id, status, items: items.length };
}

/** `ctx` for a business: competitor domains and our own domains (one query each per run). */
export async function snapshotContext(business: Business) {
  const { competitorDomainMap } = await import("../store");
  return { competitors: await competitorDomainMap(business), ours: await ourDomains(business) };
}

/**
 * `kw_positions_daily` of one business and Riga day (M5-2): per keyword, over all snapshots of the day —
 * best position of our ad, the share of snapshots where we showed in the ad block, best organic place, our local-pack presence, the most advertisers seen.
 */
export async function recomputePositions(business: Business, day: string): Promise<number> {
  const S = schema.serpSnapshots, I = schema.serpItems;
  const snaps = await db().select({ id: S.id, keywordId: S.keywordId }).from(S).where(and(eq(S.business, business), eq(S.day, day), sql`${S.status} in ('ok','empty')`, sql`${S.slot} <> 'probe'`));
  if (!snaps.length) return 0;
  const items = await db().select().from(I).where(inArray(I.snapshotId, snaps.map((s) => s.id)));
  const by = new Map<string, typeof items>();
  for (const it of items) { const a = by.get(it.snapshotId) ?? []; a.push(it); by.set(it.snapshotId, a); }
  const perKw = new Map<string, { n: number; usAd: number; bestAd: number | null; bestOrg: number | null; local: boolean; adv: number }>();
  for (const s of snaps) {
    const e = perKw.get(s.keywordId) ?? { n: 0, usAd: 0, bestAd: null, bestOrg: null, local: false, adv: 0 };
    const its = by.get(s.id) ?? [];
    e.n++;
    const ours = its.filter((x) => x.isUs && isAdBlock(x.block));
    if (ours.length) { e.usAd++; const p = Math.min(...ours.map((x) => (x.block === "ad_top" ? x.position : 100 + x.position))); e.bestAd = e.bestAd === null ? p : Math.min(e.bestAd, p); }
    const org = its.filter((x) => x.isUs && x.block === "organic").map((x) => x.position);
    if (org.length) e.bestOrg = e.bestOrg === null ? Math.min(...org) : Math.min(e.bestOrg, ...org);
    if (its.some((x) => x.isUs && x.block === "local_pack")) e.local = true;
    e.adv = Math.max(e.adv, new Set(its.filter((x) => isAdBlock(x.block)).map((x) => x.domain)).size);
    perKw.set(s.keywordId, e);
  }
  const P = schema.kwPositionsDaily;
  for (const [keywordId, e] of perKw) {
    const v = { keywordId, date: day, ourAdPosition: e.bestAd === null ? null : e.bestAd > 100 ? e.bestAd - 100 : e.bestAd, ourAdShare: Math.round((e.usAd / e.n) * 100), ourOrganicPosition: e.bestOrg, localPack: e.local, advertisersCount: e.adv };
    await db().insert(P).values(v).onConflictDoUpdate({ target: [P.keywordId, P.date], set: v });
  }
  return perKw.size;
}
