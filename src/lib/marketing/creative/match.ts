/**
 * Связь объявление ↔ материал пула (M3-6, MARKETING-PLAN A.3 / J.2): the thumbnail of an ad creative (from the API) is compared with the
 * pool — exact by SHA-256 of the bytes, else «вероятное совпадение» by a 64-bit dHash (Hamming ≤ 6). A match is only a PROPOSAL
 * (`ad_material_matches.status = proposed`); a person confirms it, then it becomes a `hash_match` link and `ads_objects.material_id`.
 * Thumbnails are fetched through `safeFetch` (SSRF guard, 2 MB), the bytes are decoded by sharp only after the type check of the pool.
 */
import { createHash } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import type { Session } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { NotFound, UserError } from "@/lib/crm/errors";
import { mutate, userActor, withTx } from "@/lib/mutate";
import { upsertLink } from "./links";

export const DHASH_MAX_DISTANCE = 6;

/** 64-bit difference hash of an image (9×8 grey). */
export async function dhash(buf: Buffer): Promise<bigint> {
  const sharp = (await import("sharp")).default;
  const px = await sharp(buf).greyscale().resize(9, 8, { fit: "fill" }).raw().toBuffer();
  let h = 0n;
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) h = (h << 1n) | (px[y * 9 + x] > px[y * 9 + x + 1] ? 1n : 0n);
  return BigInt.asIntN(64, h);
}
export function hamming(a: bigint, b: bigint): number {
  let x = BigInt.asUintN(64, a ^ b), n = 0;
  while (x) { n += Number(x & 1n); x >>= 1n; }
  return n;
}

type Fetcher = (url: string) => Promise<Buffer | null>;
async function defaultFetcher(url: string): Promise<Buffer | null> {
  const { safeFetch } = await import("@/lib/safe-fetch");
  const r = await safeFetch(url, { maxBytes: 2 * 1024 * 1024, timeoutMs: 10_000 }).catch(() => null);
  return r && r.ok && /^image\//.test(r.contentType) ? r.body : null;
}

/** Propose matches for the business's ads that have a thumbnail and no confirmed material. Returns the number of proposals. */
export async function proposeMatches(business: Business, fetcher: Fetcher = defaultFetcher): Promise<number> {
  const ads = await db().select().from(schema.adsObjects).where(and(eq(schema.adsObjects.business, business), eq(schema.adsObjects.level, "ad"), isNull(schema.adsObjects.removedAt), isNull(schema.adsObjects.materialId)));
  const mats = await db().select({ id: schema.materialItems.id, phash: schema.materialItems.phash, sha: schema.assets.sha256 }).from(schema.materialItems)
    .leftJoin(schema.assets, eq(schema.assets.id, schema.materialItems.assetId))
    .where(and(eq(schema.materialItems.business, business), isNull(schema.materialItems.deletedAt)));
  let n = 0;
  for (const ad of ads) {
    const url = ad.creative?.thumbnailUrl;
    if (!url) continue;
    const buf = await fetcher(url);
    if (!buf) continue;
    const sha = createHash("sha256").update(buf).digest("hex");
    let best: { id: string; method: "sha256" | "dhash"; distance: number } | null = null;
    const exact = mats.find((m) => m.sha === sha);
    if (exact) best = { id: exact.id, method: "sha256", distance: 0 };
    else {
      let h: bigint;
      try { h = await dhash(buf); } catch { continue; }
      for (const m of mats) {
        if (m.phash == null) continue;
        const d = hamming(h, BigInt(m.phash));
        if (d <= DHASH_MAX_DISTANCE && (!best || d < best.distance)) best = { id: m.id, method: "dhash", distance: d };
      }
    }
    if (!best) continue;
    const ins = await db().insert(schema.adMaterialMatches).values({ business, platform: ad.platform, adExternalId: ad.externalId, materialId: best.id, method: best.method, distance: best.distance }).onConflictDoNothing().returning({ id: schema.adMaterialMatches.id });
    n += ins.length;
  }
  return n;
}

export async function decideMatch(s: Session, matchId: string, accept: boolean): Promise<void> {
  const [m] = await db().select().from(schema.adMaterialMatches).where(eq(schema.adMaterialMatches.id, matchId));
  if (!m || !m.business || !s.businesses.includes(m.business)) throw new NotFound("Совпадение не найдено.");
  if (!can(s, "ads.propose", { business: m.business })) throw new UserError("Подтверждают владелец или менеджер бизнеса.", 403);
  if (m.status !== "proposed") throw new UserError("Уже решено.", 409);
  await withTx(async (tx) => {
    await tx.update(schema.adMaterialMatches).set({ status: accept ? "confirmed" : "rejected", decidedBy: s.userId, decidedAt: new Date() }).where(eq(schema.adMaterialMatches.id, matchId));
    if (accept) await tx.update(schema.adsObjects).set({ materialId: m.materialId }).where(and(eq(schema.adsObjects.platform, m.platform as "meta"), eq(schema.adsObjects.externalId, m.adExternalId), eq(schema.adsObjects.level, "ad")));
    await mutate(tx, { entityType: "ad_material_match", entityId: matchId, actor: userActor(s.userId), changes: { status: ["proposed", accept ? "confirmed" : "rejected"] } });
  });
  if (accept) await upsertLink({ platform: m.platform as "meta", adExternalId: m.adExternalId, business: m.business, source: "hash_match", materialIds: [m.materialId], confirmedBy: s.userId });
}
