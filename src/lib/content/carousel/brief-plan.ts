/**
 * «Что сделать» (owner 13.12): the person's text is the primary control of a carousel. It decides the slide count, which photo goes on
 * which slide, the language, the tone and the call to action. The text is read (fast AI tier, short timeout; `roughBriefPlan` when there
 * is none) into a `BriefPlan`, shown as one line «Понял так: …», every item of it may be changed by a tap, and the plan travels with the
 * VERBATIM brief to the existing carousel builder (slide count → the composer's range, photo order → the backgrounds, the rest as plan lines).
 * Pure: shared by the client (the line, the taps) and the server (the builder input).
 */
export type BriefLang = "lv" | "ru" | "en";
export type BriefPhoto = { assetId: string; description: string | null };
export type BriefPlan = {
  /** null: the brand's usual length decides */
  slides: number | null;
  /** asset id per slide (index 0 = slide 1); null = no photo asked for that slide. Never longer than `slides` when set. */
  photoBySlide: (string | null)[];
  language: BriefLang | null;
  tone: string | null;
  cta: string | null;
};
export const MIN_SLIDES = 1;
export const MAX_SLIDES = 10;
export const EMPTY_PLAN: BriefPlan = { slides: null, photoBySlide: [], language: null, tone: null, cta: null };

const clampSlides = (n: unknown): number | null => {
  const v = typeof n === "number" ? Math.round(n) : typeof n === "string" ? Number.parseInt(n, 10) : NaN;
  return Number.isFinite(v) ? Math.min(MAX_SLIDES, Math.max(MIN_SLIDES, v)) : null;
};
const clip = (s: unknown, n: number): string | null => (typeof s === "string" && s.trim() ? s.trim().slice(0, n) : null);

/** Any answer (the AI's, a request body) → a valid plan over THESE photos: unknown ids dropped, a photo used once, the count bounded. */
export function normalizePlan(raw: unknown, photos: readonly BriefPhoto[]): BriefPlan {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const slides = clampSlides(r.slides);
  const known = new Set(photos.map((p) => p.assetId));
  const used = new Set<string>();
  let by = Array.isArray(r.photoBySlide) ? (r.photoBySlide as unknown[]).slice(0, MAX_SLIDES).map((x) => {
    if (typeof x !== "string" || !known.has(x) || used.has(x)) return null;
    used.add(x); return x;
  }) : [];
  if (slides != null) by = by.slice(0, slides);
  while (by.length && by[by.length - 1] == null) by.pop();
  const lang = r.language === "lv" || r.language === "ru" || r.language === "en" ? r.language : null;
  return { slides, photoBySlide: by, language: lang, tone: clip(r.tone, 80), cta: clip(r.cta, 160) };
}

const NUM_WORDS: Record<string, number> = {
  "один": 1, "одного": 1, "два": 2, "двух": 2, "три": 3, "трёх": 3, "трех": 3, "четыре": 4, "четырёх": 4, "пять": 5, "пяти": 5, "шесть": 6, "шести": 6, "семь": 7, "семи": 7, "восемь": 8, "восьми": 8, "девять": 9, "десять": 10,
  "viens": 1, "divi": 2, "trīs": 3, "četri": 4, "pieci": 5, "seši": 6, "septiņi": 7, "astoņi": 8, "deviņi": 9, "desmit": 10,
  "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10,
};
const ORDINALS: [RegExp, number | "last"][] = [
  [/^(перв|pirm|first|1)/u, 1], [/^(втор|otr|second|2)/u, 2], [/^(трет|treš|third|3)/u, 3], [/^(четв|ceturt|fourth|4)/u, 4], [/^(пят|piekt|fifth|5)/u, 5],
  [/^(шест|sest|sixth|6)/u, 6], [/^(послед|pēdēj|last|финальн)/u, "last"],
];
const STOP = new Set(["фото", "фотка", "фотку", "photo", "foto", "attēls", "с", "со", "на", "и", "the", "a", "of", "with", "ar", "un", "слайд", "slide", "slaids"]);
const words = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2 && !STOP.has(w));

/** «фото 2», «второе фото», or the photo whose description shares the most words with the phrase. */
function photoFor(phrase: string, photos: readonly BriefPhoto[]): string | null {
  const n = /(?:фото|photo|foto|bild[ei]?)\s*(?:№|#|nr\.?)?\s*(\d{1,2})\b/iu.exec(phrase) ?? /(\d{1,2})\s*(?:-?[еяйо]+\s*)?(?:фото|photo|foto)/iu.exec(phrase);
  if (n) { const i = Number(n[1]) - 1; return photos[i]?.assetId ?? null; }
  const ws = words(phrase);
  if (!ws.length) return null;
  let best: { id: string; score: number } | null = null;
  for (const p of photos) {
    const d = (p.description ?? "").toLowerCase();
    if (!d) continue;
    const score = ws.filter((w) => d.includes(w.slice(0, Math.max(4, w.length - 2)))).length;
    if (score > 0 && (!best || score > best.score)) best = { id: p.assetId, score };
  }
  return best?.id ?? null;
}

/**
 * The rough reading of the text without AI (and its fallback when the AI is slow or off): the slide count («5 слайдов», «pieci slaidi»),
 * «первым / последним — фото …», the language («на латышском», «latviski», «in English»), the call to action («призыв …»).
 */
export function roughBriefPlan(brief: string, photos: readonly BriefPhoto[]): BriefPlan {
  const text = brief.trim();
  const low = text.toLowerCase();
  let slides: number | null = null;
  const m = /(\d{1,2}|[\p{L}]+)\s*(?:слайд|slaid|slide|карточ|kartīt)/iu.exec(low);
  if (m) slides = clampSlides(/^\d+$/u.test(m[1]!) ? Number(m[1]) : NUM_WORDS[m[1]!] ?? null);
  const by: (string | null)[] = [];
  const parts = low.split(/[,.;\n]+/u);
  const pendingLast: string[] = [];
  for (const part of parts) {
    const head = /^\s*(?:на\s+|uz\s+)?([\p{L}\d]+)(?:\s+(?:слайд\w*|slaid\w*|slide))?\s*(?:[-—–:]|ставь|поставь|—)?\s*(.*)$/iu.exec(part);
    if (!head) continue;
    const ord = ORDINALS.find(([re]) => re.test(head[1]!))?.[1];
    if (ord == null || !/(фото|photo|foto|снимок|kadr|bild)/iu.test(part)) continue;
    const id = photoFor(head[2] ?? part, photos);
    if (!id) continue;
    if (ord === "last") pendingLast.push(id);
    else if (!by.includes(id)) { while (by.length < ord - 1) by.push(null); by[ord - 1] = id; }
  }
  const total = slides ?? Math.max(by.length, photos.length) ?? 0;
  for (const id of pendingLast) if (total > 0 && !by.includes(id)) { while (by.length < total - 1) by.push(null); by[total - 1] = id; }
  const language: BriefLang | null = /латыш|latvisk|latvian|на lv\b/iu.test(low) ? "lv" : /русск|krievisk|in russian/iu.test(low) ? "ru" : /английск|anglisk|in english/iu.test(low) ? "en" : null;
  const cta = /(?:призыв\w*|cta|aicinājum\w*|call to action)\s*[-—:]?\s*([^.,;\n]+)/iu.exec(text)?.[1] ?? null;
  const tone = /(?:тон\w*|tonis|tone)\s*[-—:]?\s*([^.,;\n]+)/iu.exec(text)?.[1] ?? null;
  return normalizePlan({ slides, photoBySlide: by, language, cta, tone }, photos);
}

/**
 * The picked photos in slide order: the assigned ones on their slides, the rest of the pick (in the person's order) fills the free
 * slides. This is the order the builder gets as `assetIds` (its photo backgrounds go slide by slide).
 */
export function orderedPhotos(picked: readonly string[], plan: Pick<BriefPlan, "photoBySlide" | "slides">): string[] {
  const assigned = plan.photoBySlide.filter((x): x is string => !!x && picked.includes(x));
  const rest = picked.filter((x) => !assigned.includes(x));
  const n = Math.max(plan.slides ?? 0, plan.photoBySlide.length, picked.length);
  const out: string[] = [];
  for (let i = 0; i < n && (rest.length || plan.photoBySlide.slice(i).some(Boolean)); i++) {
    const a = plan.photoBySlide[i];
    if (a && picked.includes(a)) out.push(a);
    else if (rest.length) out.push(rest.shift()!);
  }
  return [...out, ...rest];
}

/** What the composer reads next to the verbatim brief (its `plan` line): the person's decisions in plain words. */
export function planMachineLines(plan: BriefPlan, describe: (assetId: string) => string | null = () => null): string {
  const out: string[] = [];
  if (plan.slides) out.push(`Ровно ${plan.slides} слайдов.`);
  plan.photoBySlide.forEach((id, i) => { if (id) out.push(`Слайд ${i + 1}: фото ${id}${describe(id) ? ` («${describe(id)!.slice(0, 80)}»)` : ""}.`); });
  if (plan.language) out.push(`Язык текста: ${plan.language}.`);
  if (plan.tone) out.push(`Тон: ${plan.tone}.`);
  if (plan.cta) out.push(`Последний слайд — призыв: ${plan.cta}.`);
  return out.join(" ");
}

/** The «Понял так» items, in order (the client renders each one as a tap target). */
export type PlanItem =
  | { kind: "slides"; n: number | null }
  | { kind: "photo"; slide: number; assetId: string; photoNo: number }
  | { kind: "language"; language: BriefLang | null }
  | { kind: "cta"; text: string }
  | { kind: "tone"; text: string };
export function planItems(plan: BriefPlan, picked: readonly string[]): PlanItem[] {
  const items: PlanItem[] = [{ kind: "slides", n: plan.slides }];
  const order = orderedPhotos(picked, plan);
  order.forEach((id, i) => { if (plan.slides == null || i < plan.slides) items.push({ kind: "photo", slide: i + 1, assetId: id, photoNo: picked.indexOf(id) + 1 }); });
  items.push({ kind: "language", language: plan.language });
  if (plan.tone) items.push({ kind: "tone", text: plan.tone });
  if (plan.cta) items.push({ kind: "cta", text: plan.cta });
  return items;
}

/** A tap on a photo item: that photo moves to the next slide (wraps); the photo that was there takes its old place. */
export function movePhotoToSlide(plan: BriefPlan, picked: readonly string[], assetId: string, slide: number): BriefPlan {
  const order = orderedPhotos(picked, plan);
  const n = Math.max(plan.slides ?? 0, order.length);
  const target = Math.min(Math.max(1, slide), Math.max(1, n));
  const from = order.indexOf(assetId);
  const next = [...order];
  while (next.length < target) next.push(null as unknown as string);
  if (from >= 0) { next[from] = next[target - 1]!; }
  next[target - 1] = assetId;
  return { ...plan, photoBySlide: next.map((x) => x ?? null) };
}
