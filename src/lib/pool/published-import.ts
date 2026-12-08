/**
 * Items imported from the brand's own published Instagram (scripts/ig-to-pool.ts, note «Из Instagram …») are finished designs:
 * carousel slides with burned-in headlines, logos, already-cut Reels. A person may still pick one by hand, but nothing picks them
 * automatically as a background or as footage (a slide drawn over an old slide shows two texts; a Reel cut from a cut Reel is ragged).
 */
import { sql, type SQL } from "drizzle-orm";
import { schema } from "@/lib/db";

export const PUBLISHED_IMPORT_RE = /^\s*Из Instagram/iu;
export const isPublishedImport = (note: string | null | undefined) => PUBLISHED_IMPORT_RE.test(note ?? "");

/** SQL: the material is NOT a published Instagram import. */
export const notPublishedImport = (): SQL => sql`coalesce(${schema.materialItems.note}, '') !~* '^\\s*Из Instagram'`;

/**
 * SQL over a query that joins `assets`: the file is not one the panel made itself (a montage export, a rendered slide: source
 * `system` / `render`, or the exported MP4 of a montage project, stored as an ordinary upload: the current export, an earlier export named after the
 * project's title, or any file that is a post's result). Auto-picked footage is always the original shoot: a Reel is never cut again from a finished Reel.
 */
export const notPanelOutput = (): SQL => sql`(coalesce(${schema.assets.source}, '') not in ('system', 'render')
  and not exists (select 1 from ${schema.materialItems} mi where mi.asset_id = ${schema.assets.id} and mi.internal)
  and not exists (select 1 from ${schema.videoProjects} vp where vp.export_asset_id = ${schema.assets.id}
    or (length(vp.title) >= 8 and ${schema.assets.originalName} like replace(replace(vp.title, '%', ''), '_', '') || '%'))
  and not exists (select 1 from ${schema.posts} p where p.output_asset_ids ? ${schema.assets.id}::text))`;

/**
 * SQL over `material_items` (no `assets` join needed): the row is a library item, not a working file the panel made itself (b-roll
 * cut, frame sheet, assembled draft, remix render, montage export: `internal`, or an asset of source `system` / `render`). The one rule
 * for every list a person sees: «Материалы», the pickers of the editor / «Ролик из материалов» / remix / studio, counts and summaries.
 * Owner 08.12: «не надо в библиотеку из 1 моего файла добавлять ещё много вырезок».
 */
export const libraryMaterial = (): SQL => sql`(${schema.materialItems.internal} = false
  and not exists (select 1 from ${schema.assets} la where la.id = ${schema.materialItems.assetId} and coalesce(la.source, '') in ('system', 'render')))`;

/**
 * SQL over `material_items`: what an AUTOMATIC pick may use as a public picture. A photo «без людей», or with people who consented
 * (peopleConsentOk; an unchecked face or a man in a plunge without consent is never chosen by the machine); video footage is the owner's own shoot and
 * stays allowed (people in a Reel are the owner's call, and speech is gated separately). One rule for every auto-pick place: the plan
 * idea's own materials (chosen by the idea engine, not by a person) and the pool fallback both use it.
 */
export const autoPickPeopleOk = (): SQL => sql`(${schema.materialItems.kind} = 'video' or ${peopleConsentOk()})`;

/**
 * SQL: a photo may be a public picture without asking — «без людей», or people WITH the shoot's valid «люди согласны» (organic consent
 * row, not revoked, not expired) and no possible minors and no special data (owner 07.12: material photos with people are fine when it
 * fits; the same rule the publication gate already enforces). Such a photo is never shown to an AI model (aiMayShowAsset stays strict).
 */
export const peopleConsentOk = (): SQL => sql`(${schema.materialItems.peopleState} = 'none' or (
  ${schema.materialItems.minorsPossible} = false and ${schema.materialItems.sensitive} = false
  and exists (select 1 from ${schema.materialConsents} mc where mc.material_id = ${schema.materialItems.id} and mc.scope = 'photo_organic'
    and mc.revoked_at is null and mc.valid_until > now())))`;
