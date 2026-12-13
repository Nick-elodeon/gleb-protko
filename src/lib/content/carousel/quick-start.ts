/** A carousel started outside the plan («+ Создать», Студия, Library «ещё одну такую»): its quiet plan idea (`/content/carousel/new`). */
export const QUICK_CAROUSEL_SOURCE = "carousel_new";
export const NEW_CAROUSEL_HREF = "/content/carousel/new";
/** the idea's one-line title: the request's first line, else «Карусель» */
export function quickCarouselTitle(brief: string): string {
  const first = brief.split("\n").map((x) => x.trim()).find(Boolean) ?? "";
  return first ? first.slice(0, 120) : "Карусель";
}
/** Where a «new carousel» link goes: the one screen; `again` carries a carousel's request, `biz` the brand. */
export function newCarouselHref(o: { biz?: string | null; again?: string | null } = {}): string {
  const q = new URLSearchParams();
  if (o.biz) q.set("biz", o.biz);
  if (o.again) q.set("again", o.again);
  const qs = q.toString();
  return qs ? `${NEW_CAROUSEL_HREF}?${qs}` : NEW_CAROUSEL_HREF;
}
/** The studio's carousel links without a home hand-off / proposal / material go to the one screen (owner 13.12). */
export function studioCarouselRedirect(sp: Record<string, string | undefined>): string | null {
  if (sp.format !== "carousel" || sp.advanced || sp.autostart || sp.briefRef || sp.brief || sp.proposal || sp.asset || sp.assets || sp.idea || sp.from || sp.preset) return null;
  return newCarouselHref({ biz: sp.biz, again: sp.again });
}
