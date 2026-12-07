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
