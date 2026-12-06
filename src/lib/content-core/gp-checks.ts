/**
 * GP rules on top of the SA quality gate (SOCIAL-ASSIST-PORT §3, F05 «Объединить»): pure, no I/O.
 * - medical promises (Polar: cold water, sauna, breathing — no «лечит», «излечивает», «гарантирует результат»);
 * - prices and money not given in the brief / catalog;
 * - Latvian text written without diacritics (ā č ē ģ ī ķ ļ ņ š ū ž);
 * - the brand's own `forbiddenClaims` (free text, one claim per line or «;»).
 * Results use the same `QualityIssue` shape and merge into the approval card `checks`.
 */
import { claimHit, forbiddenStemHit } from '../content/health-claims';
import type { CarouselComposition } from './carousel-composition';
import { assessCarouselQuality, type QualityBrief, type QualityIssue, type QualityReport } from './carousel-quality-gate';

export type GpBrief = QualityBrief & {
  /** `brand.forbiddenClaims` as stored (text). */
  forbiddenClaims?: string;
  /** Prices that may appear (from the brief or catalog facts), e.g. ["24,99 €", "35 €"]. */
  allowedPrices?: string[];
  /** Business of the carousel: Polar health / pressure and HomeStory «любое пятно» block (content/health-claims.ts). */
  business?: string | null;
};

const MEDICAL = /(?:лечит|вылеч|излеч|исцел|избав(?:ит|ляет)\s+от\s+(?:болезн|боли|депресс)|гарантир\p{L}*\s+(?:результат|выздоров|похуд)|укрепля\p{L}*\s+иммунитет|омолажива|cures?\b|heals?\b|treats?\s+(?:disease|depression|anxiety)|guaranteed\s+results?|boosts?\s+(?:your\s+)?immun|ārstē|izārstē|dziedina|garantēt\p{L}*\s+rezultāt|stiprina\s+imunitāt)/iu;
const PRICE = /(?:€\s?\d[\d\s.,]*|\d[\d\s.,]*\s?(?:€|eur\b|euro|евро|eiro))/giu;
const LV_DIACRITIC = /[āčēģīķļņšūž]/iu;
/** Frequent Latvian words that are almost always written with a diacritic; seen without → missing diacritics. */
const LV_PLAIN = /\b(?:majas|silts|siltums|udens|pirts|elpo[sš]ana|gimene|velesanas|sodien|labakais|cena|atlaide|jauns|veikals|ka|lidz)\b/iu;

const norm = (s: string) => s.replace(/\s+/g, '').replace(',', '.').toLowerCase();

function texts(c: CarouselComposition, caption: string) {
  return [
    ...c.slides.flatMap(s => [s.copy.headline, s.copy.body, s.copy.kicker ?? '', s.copy.cta ?? ''].map(text => ({ slide: s.number, text }))),
    { slide: undefined as number | undefined, text: caption },
  ].filter(x => x.text);
}

export function gpContentIssues(c: CarouselComposition, caption: string, brief: GpBrief): QualityIssue[] {
  const out: QualityIssue[] = [];
  const add = (code: string, severity: 'block' | 'warn', detail: string, slide?: number) => out.push({ code, severity, detail, ...(slide ? { slide } : {}) });
  const request = brief.requestText ?? '';
  const all = texts(c, caption);
  for (const t of all) if (MEDICAL.test(t.text) && !MEDICAL.test(request)) { add('MEDICAL_PROMISE', 'block', 'a medical / health promise that the brand must not make', t.slide); break; }
  // the shared brand rule (health-claims.ts): Polar never names a body / health effect or pushes; the person's own request does not lift it
  if (!out.some((i) => i.code === 'MEDICAL_PROMISE')) for (const t of all) {
    const hit = claimHit(brief.business, t.text);
    if (hit) { add(brief.business === 'polar' ? 'MEDICAL_PROMISE' : 'BRAND_FORBIDDEN', 'block', `contains a claim the brand never makes: «${hit.slice(0, 40)}»`, t.slide); break; }
  }
  const allowed = new Set([...(brief.allowedPrices ?? []), ...(request.match(PRICE) ?? [])].map(norm));
  for (const t of all) {
    const found = (t.text.match(PRICE) ?? []).filter(p => !allowed.has(norm(p)));
    if (found.length) { add('PRICE_NOT_SUPPLIED', 'block', `price ${found[0].trim()} is not in the brief or catalog`, t.slide); break; }
  }
  if (brief.language === 'lv') {
    const joined = all.map(t => t.text).join(' ');
    if (joined.replace(/[^\p{L}]/gu, '').length >= 30 && !LV_DIACRITIC.test(joined) && LV_PLAIN.test(joined)) add('LV_NO_DIACRITICS', 'warn', 'Latvian text without diacritics (ā, č, ē, ģ, ī, ķ, ļ, ņ, š, ū, ž)');
  }
  for (const t of all) {
    const f = forbiddenStemHit(brief.forbiddenClaims, t.text);
    if (f) { add('BRAND_FORBIDDEN', 'block', `contains a claim the brand forbids: «${f.slice(0, 40)}»`, t.slide); break; }
  }
  return out;
}

/** SA gate + GP rules in one report. */
export function assessGpCarousel(c: CarouselComposition, caption: string, brief: GpBrief): QualityReport {
  const base = assessCarouselQuality(c, caption, brief);
  const issues = [...base.issues, ...gpContentIssues(c, caption, brief)];
  const blocked = issues.filter(i => i.severity === 'block');
  return { issues, blocked, pass: blocked.length === 0 };
}

/** Approval card checks (`approvals.checks`): one line per issue, Russian labels. */
export const ISSUE_LABEL: Record<string, string> = {
  PLACEHOLDER_TEXT: 'Заглушка в тексте', CAPTION_MISSING: 'Нет подписи', CAPTION_TOO_LONG: 'Подпись длиннее 2200 знаков',
  DISCOUNT_WITHOUT_SALE: 'Скидка, которой нет в брифе', FAKE_URGENCY: 'Срочность, которой нет в брифе', HEADLINE_LONG: 'Длинный заголовок',
  BODY_LONG: 'Много текста на слайде', WRONG_LANGUAGE: 'Не тот язык', MIXED_SCRIPT: 'Смешаны кириллица и латиница', GENERIC_HOOK: 'Шаблонное начало',
  MISSING_CTA: 'Нет призыва на последнем слайде', INTRA_REPEAT: 'Повтор заголовков', DUPLICATE_RECENT: 'Похоже на недавний пост',
  CAPTION_STYLE: 'Больше 12 хештегов', MEDICAL_PROMISE: 'Медицинское обещание', PRICE_NOT_SUPPLIED: 'Цена не из брифа',
  LV_NO_DIACRITICS: 'Латышский без диакритики', BRAND_FORBIDDEN: 'Запрет бренда',
};
