import { PAGE } from "./library-types";

export type LibrarySP = { q?: string; status?: string; format?: string; fav?: string; tag?: string; sort?: string; archived?: string };

/**
 * The address of the page (its filters) as the query of GET /api/content/library — the same parameters LibraryView sends.
 * Round 7: the first answer is rendered here, so «Все · 24 · Ждут одобрения · 3 …» are in the first paint, not after a delay.
 */
export function firstLibraryQuery(sp: LibrarySP, scope: string): URLSearchParams {
  const p = new URLSearchParams();
  if (sp.q?.trim()) p.set("q", sp.q.trim());
  if (sp.status) p.set("status", sp.status);
  if (sp.format) p.set("format", sp.format);
  if (scope === "polar" || scope === "homestory") p.set("business", scope);
  if (sp.fav === "1") p.set("favorite", "1");
  if (sp.tag) p.set("tag", sp.tag);
  if (sp.sort && sp.sort !== "new") p.set("sort", sp.sort);
  if (sp.archived === "1") p.set("archived", "1");
  p.set("limit", String(PAGE));
  return p;
}

