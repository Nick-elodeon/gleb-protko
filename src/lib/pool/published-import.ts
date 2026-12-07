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
  and not exists (select 1 from ${schema.videoProjects} vp where vp.export_asset_id = ${schema.assets.id}
    or (length(vp.title) >= 8 and ${schema.assets.originalName} like replace(replace(vp.title, '%', ''), '_', '') || '%'))
  and not exists (select 1 from ${schema.posts} p where p.output_asset_ids ? ${schema.assets.id}::text))`;

/**
 * SQL over `material_items`: what an AUTOMATIC pick may use as a public picture. A photo only when a person or the detector marked it
 * «без людей» (a client's face or a man in a plunge must never be chosen by the machine); video footage is the owner's own shoot and
 * stays allowed (people in a Reel are the owner's call, and speech is gated separately). One rule for every auto-pick place: the plan
 * idea's own materials (chosen by the idea engine, not by a person) and the pool fallback both use it.
 */
export const autoPickPeopleOk = (): SQL => sql`(${schema.materialItems.kind} = 'video' or ${schema.materialItems.peopleState} = 'none')`;
