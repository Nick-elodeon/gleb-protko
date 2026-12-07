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
import { notPanelOutput, notPublishedImport, peopleConsentOk } from "@/lib/pool/published-import";
import { topicScore } from "@/lib/pool/topic-match";

export type BrandPhoto = { assetId: string; materialId: string };


/**
 * Up to `n` photos for slides, best first: topic fit with the slide's picture request (tags, description; any language), then the least used. A photo that does not fit the topic is never taken.
 * `exclude` = assets already on this carousel. `hints[i]` is the text of the i-th wanted slide.
 */
export async function pickBrandPhotos(business: Business, hints: string[], exclude: string[] = [], opts: { anyFits?: boolean } = {}): Promise<Array<BrandPhoto | null>> {
  if (!hints.length) return [];
  const rows = await db().select({ m: schema.materialItems, dataClass: schema.assets.dataClass, visibility: schema.assets.visibility, mime: schema.assets.mime, kind: schema.assets.kind })
    .from(schema.materialItems).innerJoin(schema.assets, eq(schema.assets.id, schema.materialItems.assetId))
    .where(and(
      eq(schema.materialItems.kind, "photo"), isNotNull(schema.materialItems.assetId), isNull(schema.materialItems.deletedAt),
      eq(schema.materialItems.state, "ready"), peopleConsentOk(),
      or(eq(schema.materialItems.business, business), isNull(schema.materialItems.business)),
      inArray(schema.materialItems.rights, ["own", "stock_licensed"]), isNull(schema.assets.deletedAt), eq(schema.assets.kind, "image"),
      inArray(schema.assets.dataClass, ["C0", "C1", "C2"]), notPublishedImport(), notPanelOutput(),
    ))
    .orderBy(asc(schema.materialItems.usesCount), asc(sql`coalesce(${schema.materialItems.lastUsedAt}, 'epoch'::timestamptz)`), asc(schema.materialItems.id)).limit(60);
  const taken = new Set(exclude);
  // «без людей» must be confirmed (person/detector) and AI-describable; people photos passed the consent rule in SQL (never shown to AI)
  const ok = rows.filter((r) => r.m.assetId && !taken.has(r.m.assetId) && (r.m.peopleState !== "none"
    || (aiMayDescribe(r.m, { describePeopleless: true, assetClass: r.dataClass }).ok && ["human", "detector"].includes(r.m.peopleSource ?? ""))));
  const pool = ok.map((r) => ({ id: r.m.id, assetId: r.m.assetId!, text: [r.m.title ?? "", r.m.description ?? "", ...(r.m.tagsAi ?? []), ...(r.m.tagsManual ?? [])].join(" ") }));
  const out: Array<BrandPhoto | null> = [];
  for (const hint of hints) {
    // a photo stands in for a missing picture ONLY when it fits the slide's topic (topic-match.ts): no match = the slide stays typography (unless a person asked for it)
    // `anyFits`: the person asked for «фото из материалов» for this very slide — the best peopleless photo is taken even with no topic overlap
    let best = -1, bestScore = opts.anyFits ? -1 : 0;
    pool.forEach((p, i) => { if (p.assetId === "") return; const s = topicScore(hint, p.text); if (s > bestScore) { best = i; bestScore = s; } });
    if (best < 0) { out.push(null); continue; }
    const p = pool[best]!;
    out.push({ assetId: p.assetId, materialId: p.id });
    p.assetId = "";   // one photo per slide
  }
  return out;
}
