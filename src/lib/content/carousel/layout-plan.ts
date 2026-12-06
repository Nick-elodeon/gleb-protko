/**
 * Layout planning before the render: what is behind each slide. Pure (no DB, no network), so the rules are tested alone.
 *
 * The person picked `photos` photos for a carousel of `slides.length` slides. When there are fewer photos than slides the final
 * variant is analysed up front and every slide gets a source:
 *  - `photo`  — one of the picked photos (in the order picked: the first is the best one → the cover);
 *  - `ai`     — a generated picture (only when generation is available; otherwise the build falls back to a brand photo or to design);
 *  - `design` — a designed slide without a photo: type, numbers, lists, template graphics.
 * Rules: the cover always has the best photo; photos are spread over the carousel (never all at the start) and are not placed
 * next to each other while there is room; «number / list / comparison / closing CTA» slides read well as design and are not given a
 * photo while another slide can take it; a long run of design slides gets a picture in the middle when one can be generated.
 */
import { listItems } from "@/lib/content-core/carousel-styled-layout";

export type BgSource = "photo" | "ai" | "design";
export type PlanSlide = { role: string; headline: string; body: string };
export type SlidePlan = { source: BgSource; /** index in the picked photos (source `photo`) */ photo?: number };

/** A slide that is strong as a typographic / graphic slide: closing call, comparison, a list, a number in the headline. */
export function designFriendly(s: PlanSlide, index: number): boolean {
  if (index === 0) return false;
  if (s.role === "cta" || s.role === "comparison") return true;
  if (listItems(s.body).length >= 2) return true;
  return /^\s*\d/u.test(s.headline) || /\d{2,}/u.test(s.headline) || /^\s*\d[\d\s.,%€]*\s*$/u.test(s.body);
}

export function planSources(slides: PlanSlide[], photos: number, canGenerate: boolean): SlidePlan[] {
  const n = slides.length;
  const plan: SlidePlan[] = slides.map(() => ({ source: "design" as BgSource }));
  if (!n) return plan;
  const p = Math.min(photos, n);
  if (p >= n) { plan.forEach((x, i) => { x.source = "photo"; x.photo = i; }); return plan; }
  if (p > 0) {
    const chosen: number[] = [0];
    const friendly = slides.map(designFriendly);
    const free = (i: number) => i > 0 && !chosen.includes(i);
    const targetOf = (k: number) => Math.min(n - 1, Math.round((k * n) / p));
    for (let k = 1; k < p; k++) {
      const target = targetOf(k);
      const pool = (strict: boolean) => Array.from({ length: n }, (_, i) => i).filter((i) => free(i) && (!strict || !friendly[i]) && (!strict || !chosen.some((c) => Math.abs(c - i) === 1)));
      // best: not a design slide and not next to a photo; then not next to a photo; then anything free (the closing slide last)
      let cands = pool(true);
      if (!cands.length) cands = Array.from({ length: n }, (_, i) => i).filter((i) => free(i) && !chosen.some((c) => Math.abs(c - i) === 1) && i !== n - 1);
      if (!cands.length) cands = Array.from({ length: n }, (_, i) => i).filter(free).sort((a, b) => Number(friendly[a]) - Number(friendly[b]));
      cands.sort((a, b) => Math.abs(a - target) - Math.abs(b - target) || a - b);
      chosen.push(cands[0]!);
    }
    chosen.sort((a, b) => a - b).forEach((slideIndex, k) => { plan[slideIndex] = { source: "photo", photo: k }; });
  }
  if (canGenerate) {
    // a slide without a photo that is not a design slide gets a generated picture
    slides.forEach((s, i) => { if (plan[i]!.source === "design" && !designFriendly(s, i)) plan[i] = { source: "ai" }; });
  }
  // three design slides in a row are monotone: the middle one gets a picture when one can be generated
  if (canGenerate) {
    for (let i = 1; i + 1 < n; i++) {
      if (plan[i - 1]!.source === "design" && plan[i]!.source === "design" && plan[i + 1]!.source === "design" && slides[i]!.role !== "cta") plan[i] = { source: "ai" };
    }
  }
  return plan;
}
