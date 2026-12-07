/**
 * Where the layer editor meets the composition (package C). Pure.
 *  - `syncCopyFromLayouts`: text typed on the canvas goes back into the composition (alt texts, checks, exports use it).
 *  - `patchCopyIntoLayout`: a later text edit of a slide the person arranged by hand changes the TEXT only; positions, sizes,
 *    colours and extra layers stay.
 *  - `applyTitleScale`: the owner-approved layout preference (lesson → `brand.typography.titleScale`) for generated layouts.
 */
import { layoutToSvg, fitCtaButton, updateLayoutElement, type SlideLayout, type LayoutElement } from "@/lib/content-core/carousel-layout";
import type { CarouselComposition } from "@/lib/content-core";
import { designBody } from "@/lib/content/carousel/design";
import { dropDerivedAlt } from "@/lib/content-core/carousel-alt-text";

const textEl = (l: SlideLayout, id: string) => l.elements.find((e): e is Extract<LayoutElement, { kind: "text" }> => e.id === id && e.kind === "text" && !e.hidden);
const same = (a: string, b: string) => a.trim().toUpperCase() === b.trim().toUpperCase();
const cut = (s: string, n: number) => s.trim().slice(0, n);

export function syncCopyFromLayouts(composition: CarouselComposition, layouts: Record<number, SlideLayout>, brandName: string): CarouselComposition {
  const next = structuredClone(composition);
  next.slides.forEach((s, idx) => {
    const l = layouts[idx];
    if (!l) return;
    // decided on the OLD text: a derived alt follows the new text, the person's own alt stays
    const before = { headline: s.copy.headline, body: s.copy.body, alt: s.copy.alt };
    dropDerivedAlt(before);
    const copy = s.copy as Record<string, unknown>;
    const h = textEl(l, "headline");
    if (h && h.text.trim() && !same(h.text, s.copy.headline)) copy.headline = cut(h.text, 180);
    const b = textEl(l, "body");
    // A design joins a list body into one paragraph (`designBody`): unchanged text keeps the list as written.
    if (b && !same(b.text, s.copy.body) && !same(b.text, designBody(s.copy.body))) copy.body = cut(b.text, 1200);
    // A brand list slide draws the body as items (`item-1…`): one item per line.
    const items = l.elements.filter((e): e is Extract<LayoutElement, { kind: "text" }> => e.kind === "text" && !e.hidden && /^item-\d+$/u.test(e.id)).map((e) => e.text.trim()).filter(Boolean);
    if (!b && items.length && items.join("\n") !== s.copy.body.split(/\r?\n/u).map((x) => x.replace(/^\s*(?:[-•–—*]|\d{1,2}[.)])\s*/u, "").trim()).filter(Boolean).join("\n")) copy.body = cut(items.join("\n"), 1200);
    const k = textEl(l, "brand-name");
    if (k && !same(k.text, s.copy.kicker?.trim() || brandName)) { if (k.text.trim()) copy.kicker = cut(k.text, 60); }
    const c = textEl(l, "cta-label");
    if (c && !same(c.text, s.copy.cta ?? "")) { if (c.text.trim()) copy.cta = cut(c.text, 40); }
    if (before.alt === undefined) delete copy.alt;
  });
  return next;
}

/** Text of the composition into a hand-arranged layout. Throws when the text does not fit (the caller falls back to a default layout). */
export function patchCopyIntoLayout(layout: SlideLayout, copy: { headline: string; body: string; kicker?: string; cta?: string }, brandName: string): SlideLayout {
  let out = layout;
  const set = (id: string, text: string) => { const e = textEl(out, id); if (e && !same(e.text, text)) out = updateLayoutElement(out, id, { text }); };
  const h = textEl(out, "headline");
  // The brand style decides capitals: a headline drawn as written stays as written.
  const caps = !h || h.text === h.text.toUpperCase();
  set("headline", caps ? copy.headline.toUpperCase() : copy.headline);
  set("body", copy.body);
  set("brand-name", (copy.kicker?.trim() || brandName).toUpperCase());
  if (copy.cta?.trim()) { const before = out; set("cta-label", copy.cta.trim().toUpperCase()); if (out !== before) out = fitCtaButton(out); }
  layoutToSvg(out); // throws CAROUSEL_RENDER_COPY_OVERFLOW if a text no longer fits its box
  return out;
}

/** Scale the headline of a generated layout (0.7–1.3). Unchanged when it would not fit. */
export function applyTitleScale(layout: SlideLayout, scale: number | undefined): SlideLayout {
  if (!scale || scale === 1 || !Number.isFinite(scale)) return layout;
  const h = textEl(layout, "headline");
  if (!h) return layout;
  const k = Math.min(1.3, Math.max(0.7, scale));
  const fontSize = Math.min(140, Math.max(40, Math.round(h.fontSize * k)));
  try {
    const out = updateLayoutElement(layout, "headline", { fontSize, lineHeight: Math.round((h.lineHeight ?? Math.round(h.fontSize * 1.2)) * (fontSize / h.fontSize)) });
    layoutToSvg(out);
    return out;
  } catch { return layout; }
}
