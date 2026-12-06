import type { CarouselComposition } from './carousel-composition';

/**
 * Deterministic, free quality gate for a composed carousel (no I/O, no model calls).
 * `block` issues are risky claims or unusable text: the composer gets one repair round, and if one is left the
 * job fails before any paid image is generated. `warn` issues are recorded for the reviewer and never stop a run.
 */
export type QualityIssue = { code: string; severity: 'block' | 'warn'; slide?: number; detail: string };
export type QualityBrief = {
  language: 'lv' | 'ru' | 'en';
  /** Everything the person wrote for this run: request, plan, revision instructions. Claims found here are theirs. */
  requestText?: string;
  /** Catalog items allowed to carry sale wording (confirmed old price and end date). */
  catalogHasSale?: boolean;
  /** First-slide headlines of the brand's latest carousels, newest first. */
  recentHeadlines?: string[];
};
export type QualityReport = { issues: QualityIssue[]; blocked: QualityIssue[]; pass: boolean };

const plain = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const words = (value: string) => plain(value).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const trigrams = (value: string) => { const text = ` ${plain(value).replace(/\s+/gu, ' ').trim()} `; const set = new Set<string>(); for (let i = 0; i + 3 <= text.length; i++) set.add(text.slice(i, i + 3)); return set; };
export function similarity(a: string, b: string) {
  const x = trigrams(a), y = trigrams(b);
  if (!x.size || !y.size) return 0;
  let shared = 0; for (const item of x) if (y.has(item)) shared++;
  return shared / (x.size + y.size - shared);
}

const SALE = /скидк|распродаж|акци[яию]|sale\b|discount|atlaid|izpārdoš|akcij|(?<![\w])[-−–]\s?\d{1,2}\s?%/iu;
const URGENCY = /только сегодня|последний день|последние дни|осталось\s+\d|ограниченн|limited (?:time|offer|stock)|only today|last chance|today only|tikai šodien|pēdējās dienas|pēdējā diena|ierobežots/iu;
const PLACEHOLDER = /lorem ipsum|\[\s*(?:\.\.\.|…|[A-Za-zА-Яа-я ]{1,20})\s*\]|\{\{|\bTODO\b|\bundefined\b|\bnull\b|\bNaN\b/iu;
const GENERIC_HOOK = /^(?:откройте для себя|представляем|добро пожаловать|не упустите|atklājiet|iepazīstiet|discover|introducing|welcome to|знаете ли вы|в этом посте|мы рады|сегодня (?:расскажем|поговорим)|привет|друзья|zinājāt vai|šajā ierakstā|mēs priecājamies|sveiki)/iu;
const CYRILLIC = /\p{Script=Cyrillic}/u;
const LATIN = /\p{Script=Latin}/u;

type Fields = { slide?: number; label: string; text: string };
function fieldsOf(composition: CarouselComposition, caption: string): Fields[] {
  return [
    ...composition.slides.flatMap(item => [
      { slide: item.number, label: 'headline', text: item.copy.headline },
      { slide: item.number, label: 'body', text: item.copy.body },
      { slide: item.number, label: 'kicker', text: item.copy.kicker ?? '' },
      { slide: item.number, label: 'cta', text: item.copy.cta ?? '' },
    ]),
    { label: 'caption', text: caption },
  ].filter(field => field.text);
}

export function assessCarouselQuality(composition: CarouselComposition, caption: string, brief: QualityBrief): QualityReport {
  const issues: QualityIssue[] = [];
  const add = (code: string, severity: 'block' | 'warn', detail: string, slide?: number) => issues.push({ code, severity, detail, ...(slide ? { slide } : {}) });
  const fields = fieldsOf(composition, caption);
  const requested = brief.requestText ?? '';

  for (const field of fields) {
    if (PLACEHOLDER.test(field.text)) add('PLACEHOLDER_TEXT', 'block', `${field.label} contains placeholder text`, field.slide);
  }
  const trimmed = caption.trim();
  if (!trimmed) add('CAPTION_MISSING', 'block', 'the caption is empty');
  else if (caption.length > 2200) add('CAPTION_TOO_LONG', 'block', `the caption is ${caption.length} characters; Instagram allows 2200`);

  if (!brief.catalogHasSale && !SALE.test(requested)) {
    for (const field of fields) if (SALE.test(field.text)) { add('DISCOUNT_WITHOUT_SALE', 'block', `${field.label} mentions a discount or sale that nobody supplied`, field.slide); break; }
  }
  if (!URGENCY.test(requested)) {
    for (const field of fields) if (URGENCY.test(field.text)) { add('FAKE_URGENCY', 'block', `${field.label} creates urgency or scarcity that nobody supplied`, field.slide); break; }
  }

  for (const item of composition.slides) {
    const headline = item.copy.headline;
    if (headline.length > 40 || words(headline).length > 6) add('HEADLINE_LONG', 'warn', 'the headline is long for a slide', item.number);
    if (item.copy.body.length > 120) add('BODY_LONG', 'warn', 'the body text is long for a slide', item.number);
    const letters = (headline + ' ' + item.copy.body).replace(/[^\p{L}]/gu, '');
    const latin = (letters.match(/\p{Script=Latin}/gu) ?? []).length;
    const cyr = (letters.match(/\p{Script=Cyrillic}/gu) ?? []).length;
    if (letters.length >= 20) {
      if (brief.language === 'ru' && latin / letters.length > 0.5) add('WRONG_LANGUAGE', 'warn', 'most letters are Latin in a Russian carousel', item.number);
      if (brief.language !== 'ru' && cyr / letters.length > 0.3) add('WRONG_LANGUAGE', 'warn', 'Cyrillic text in a non-Russian carousel', item.number);
    }
    for (const word of `${headline} ${item.copy.body}`.split(/\s+/u)) if (word.length > 2 && CYRILLIC.test(word) && LATIN.test(word) && !/^[\p{L}\d.-]*\d/u.test(word)) { add('MIXED_SCRIPT', 'warn', `"${word.slice(0, 24)}" mixes Cyrillic and Latin letters`, item.number); break; }
  }
  const first = composition.slides[0];
  if (first && GENERIC_HOOK.test(first.copy.headline.trim())) add('GENERIC_HOOK', 'warn', 'the opening headline is a cliché', 1);
  const last = composition.slides.at(-1);
  if (last && composition.slides.length > 1 && last.role !== 'cta' && !last.copy.cta) add('MISSING_CTA', 'warn', 'the last slide has no call to action', last.number);
  for (let i = 0; i < composition.slides.length; i++) for (let j = i + 1; j < composition.slides.length; j++) {
    const a = composition.slides[i]!.copy.headline, b = composition.slides[j]!.copy.headline;
    if (a.length > 8 && b.length > 8 && similarity(a, b) >= 0.6) add('INTRA_REPEAT', 'warn', `slides ${i + 1} and ${j + 1} have almost the same headline`, j + 1);
  }
  if (first) for (const recent of brief.recentHeadlines ?? []) {
    const score = similarity(first.copy.headline, recent);
    if (score >= 0.9) { add('DUPLICATE_RECENT', 'block', 'the opening headline repeats a recent carousel of this brand', 1); break; }
    if (score >= 0.55) { add('DUPLICATE_RECENT', 'warn', 'the opening headline is close to a recent carousel of this brand', 1); break; }
  }
  const tags = (caption.match(/#[\p{L}\d_]+/gu) ?? []).length;
  if (trimmed && tags > 12) add('CAPTION_STYLE', 'warn', 'the caption has more than 12 hashtags');

  const blocked = issues.filter(item => item.severity === 'block');
  return { issues, blocked, pass: blocked.length === 0 };
}

/** Short plain-English list for the repair prompt. */
export function describeQualityIssues(issues: QualityIssue[]) {
  return issues.map(item => `${item.code}${item.slide ? ` (slide ${item.slide})` : ''}: ${item.detail}`).join('; ');
}
