/**
 * Starting design lessons (ported from Social Assist `GLOBAL_LESSONS`, brand-neutral: no names, products, colours or client text).
 * They are the BASE of every carousel brief; the lessons a brand's owner approved come first and win a conflict (`activeLessons`).
 * Already covered by `content-core/carousel-composition-policy.ts` (collisions / clipping, contrast, proofreading) and therefore not repeated here.
 * The client-specific Euroled lessons are not part of this list.
 */
export type SeedLesson = { id: string; rule: string; scope: string };

export const SEED_LESSONS: SeedLesson[] = [
  { id: "seed:legible-text-on-photo", scope: "all", rule: "Text must stay readable on any photo: darken the area behind it with a soft gradient, and never put grey or low-contrast text over a grey or busy interior." },
  { id: "seed:no-bands-or-frames", scope: "all", rule: "Generated pictures must fill the slide edge to edge: no flat bars, bands, borders or frames at the top or bottom unless the request asks for one." },
  { id: "seed:no-internal-labels-on-slides", scope: "all", rule: "Internal labels such as the slide role (hook, cta) are instructions for the system and must never be printed on a slide." },
  { id: "seed:short-capital-headline-with-accent", scope: "all", rule: "A strong slide has a short headline (about six words or fewer) with one key word in the brand accent colour, a small topic line above it, and the detail in the body text." },
  { id: "seed:vivid-first-slide", scope: "hook", rule: "The first slide needs an eye-catching visual: a rich interior, scene or visualisation chosen for the situation. An abstract, plain or text-only cover is weak unless the request asks for it." },
  { id: "seed:dark-premium-scenes-for-text", scope: "all", rule: "Prefer calm, darker, premium-looking scenes with a quiet area for the headline: they give light text strong contrast and look more expensive than bright cluttered ones." },
  { id: "seed:show-product-in-use", scope: "catalog-image", rule: "Show the product in use as a believable visualisation instead of a cropped catalogue photo. When the exact catalogue photo is needed, show it whole on a clean card with its name and price taken from the page." },
  { id: "seed:vary-the-pictures", scope: "all", rule: "Each generated picture in a carousel should differ in scene, angle or distance from the others while keeping one visual medium and mood; do not repeat the same composition." },
  { id: "seed:sell-the-feeling", scope: "all", rule: "Write copy that sells the feeling or outcome for the customer, not a dry inventory. Concrete facts support the feeling instead of replacing it." },
  { id: "seed:closing-slide-invites-to-explore", scope: "cta", rule: "The closing slide may invite people to explore the wider range, not only the items shown in the carousel, and should do so without implying that unshown products were presented." },
  { id: "seed:lessons-are-defaults", scope: "all", rule: "Design lessons are defaults, not commands: a concrete request always wins, and a lesson must never override product truth or brand safety." },
];

/** Owner-approved lessons first (they win), then the seed up to `max` lines in total; a seed line never repeats an approved rule. */
export function withSeedLessons<T extends { id: string; rule: string; scope: string }>(approved: T[], max = 24): Array<T | SeedLesson> {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/gu, " ").trim();
  const have = new Set(approved.map((l) => norm(l.rule)));
  const out: Array<T | SeedLesson> = [...approved];
  for (const s of SEED_LESSONS) { if (out.length >= max) break; if (!have.has(norm(s.rule))) out.push(s); }
  return out;
}
