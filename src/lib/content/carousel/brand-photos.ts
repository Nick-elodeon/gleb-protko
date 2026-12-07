/**
 * When the picture a slide asked for cannot be generated (no Gemini key, the limit is spent, a refusal), the slide takes a photo
 * from the brand's own materials instead of staying an empty typographic slide. The slide is drawn locally (no model sees the photo),
 * but it is published, so the rules are strict:
 *  - the material belongs to THIS business or to «Общее» (never the other brand);
 *  - ready (reviewed), not on hold / in the trash / deleted, no possible minors, no sensitive caption;
 *  - «без людей» confirmed by a person or the detector (no client faces on a public slide), and the owner's "AI allowed" mark never overrides it;
 *  - own or licensed stock rights; the file is a public-library-safe class (C0–C2), never health (C3/C4).
 * The gate is `aiMayDescribe` (src/lib/pool/gate.ts) with the peopleless switch treated as on: the same rule as «ИИ может видеть», minus the setting.
 */
import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { aiMayDescribe } from "@/lib/pool/gate";
import { notPanelOutput, notPublishedImport } from "@/lib/pool/published-import";

export type BrandPhoto = { assetId: string; materialId: string };

const words = (s: string) => new Set((s.toLowerCase().match(/[\p{L}]{4,}/gu) ?? []));

/**
 * Up to `n` photos for slides, best first: topic overlap with the slide's picture request (tags, description), then the least used.
 * `exclude` = assets already on this carousel. `hints[i]` is the text of the i-th wanted slide.
 */
export async function pickBrandPhotos(business: Business, hints: string[], exclude: string[] = []): Promise<Array<BrandPhoto | null>> {
  if (!hints.length) return [];
  const rows = await db().select({ m: schema.materialItems, dataClass: schema.assets.dataClass, visibility: schema.assets.visibility, mime: schema.assets.mime, kind: schema.assets.kind })
    .from(schema.materialItems).innerJoin(schema.assets, eq(schema.assets.id, schema.materialItems.assetId))
    .where(and(
      eq(schema.materialItems.kind, "photo"), isNotNull(schema.materialItems.assetId), isNull(schema.materialItems.deletedAt),
      eq(schema.materialItems.state, "ready"), eq(schema.materialItems.peopleState, "none"),
      or(eq(schema.materialItems.business, business), isNull(schema.materialItems.business)),
      inArray(schema.materialItems.rights, ["own", "stock_licensed"]), isNull(schema.assets.deletedAt), eq(schema.assets.kind, "image"),
      inArray(schema.assets.dataClass, ["C0", "C1", "C2"]), notPublishedImport(), notPanelOutput(),
    ))
    .orderBy(asc(schema.materialItems.usesCount), asc(sql`coalesce(${schema.materialItems.lastUsedAt}, 'epoch'::timestamptz)`), asc(schema.materialItems.id)).limit(60);
  const taken = new Set(exclude);
  const ok = rows.filter((r) => r.m.assetId && !taken.has(r.m.assetId) && aiMayDescribe(r.m, { describePeopleless: true, assetClass: r.dataClass }).ok
    && ["human", "detector"].includes(r.m.peopleSource ?? ""));
  const pool = ok.map((r) => ({ id: r.m.id, assetId: r.m.assetId!, text: words([r.m.description ?? "", ...(r.m.tagsAi ?? []), ...(r.m.tagsManual ?? [])].join(" ")) }));
  const out: Array<BrandPhoto | null> = [];
  for (const hint of hints) {
    const w = words(hint);
    let best = -1, bestScore = -1;
    pool.forEach((p, i) => { if (p.assetId === "") return; let s = 0; for (const x of w) if (p.text.has(x)) s++; if (s > bestScore) { best = i; bestScore = s; } });
    if (best < 0) { out.push(null); continue; }
    const p = pool[best]!;
    out.push({ assetId: p.assetId, materialId: p.id });
    p.assetId = "";   // one photo per slide
  }
  return out;
}
