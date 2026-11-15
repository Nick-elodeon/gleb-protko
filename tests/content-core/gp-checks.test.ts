/** GP rules on top of the SA quality gate (package A): medical promises, prices, LV diacritics, brand forbidden claims. */
import { describe, expect, it } from 'vitest';
import { assessGpCarousel, gpContentIssues, ISSUE_LABEL } from '@/lib/content-core/gp-checks';
import type { CarouselComposition } from '@/lib/content-core/carousel-composition';

const slide = (number: number, headline: string, body = 'Короткий текст', role = 'benefit', cta?: string) => ({ number, role, copy: { headline, body, ...(cta ? { cta } : {}) }, visual: { strategy: 'typographic' }, claimsToReview: [] });
const make = (slides: ReturnType<typeof slide>[], language: 'ru' | 'lv' | 'en' = 'ru') => ({ version: 1, language, artDirection: 'calm', slides, humanReviewRequired: true }) as unknown as CarouselComposition;
const codes = (c: CarouselComposition, caption: string, b: Parameters<typeof gpContentIssues>[2]) => gpContentIssues(c, caption, b).map(i => i.code);

describe('gpContentIssues', () => {
  const clean = make([slide(1, 'Утро в купели', 'Холодная вода +4 °C', 'hook'), slide(2, 'Запись в профиле', 'Ждём вас', 'cta', 'Записаться')]);
  it('a clean Polar carousel passes the SA gate and the GP rules', () => {
    const r = assessGpCarousel(clean, 'Холод и тепло. #polar', { language: 'ru' });
    expect(r.pass).toBe(true);
    expect(r.issues).toEqual([]);
  });
  it('blocks medical promises in ru / en / lv unless the person wrote them', () => {
    expect(codes(make([slide(1, 'Купель лечит простуду')]), 'x', { language: 'ru' })).toContain('MEDICAL_PROMISE');
    expect(codes(make([slide(1, 'Cold water cures stress')], 'en'), 'x', { language: 'en' })).toContain('MEDICAL_PROMISE');
    expect(codes(make([slide(1, 'Pirts stiprina imunitāti')], 'lv'), 'x', { language: 'lv' })).toContain('MEDICAL_PROMISE');
    expect(codes(clean, 'Укрепляет иммунитет', { language: 'ru' })).toContain('MEDICAL_PROMISE');
  });
  it('blocks prices that are not in the brief or the catalog', () => {
    expect(codes(make([slide(1, 'Сеанс всего 25 €')]), 'x', { language: 'ru' })).toContain('PRICE_NOT_SUPPLIED');
    expect(codes(make([slide(1, 'Сеанс всего 25 €')]), 'x', { language: 'ru', requestText: 'цена сеанса 25 €' })).not.toContain('PRICE_NOT_SUPPLIED');
    expect(codes(make([slide(1, 'Virtene 24,99 €')], 'lv'), 'x', { language: 'lv', allowedPrices: ['24,99 €'] })).not.toContain('PRICE_NOT_SUPPLIED');
  });
  it('warns about Latvian without diacritics; real Latvian passes', () => {
    expect(codes(make([slide(1, 'Silts udens majas', 'Sodien jauns veikals ka vienmer')], 'lv'), 'x', { language: 'lv' })).toContain('LV_NO_DIACRITICS');
    expect(codes(make([slide(1, 'Silts ūdens mājās', 'Šodien jauns veikals kā vienmēr')], 'lv'), 'x', { language: 'lv' })).not.toContain('LV_NO_DIACRITICS');
  });
  it('blocks the brand forbidden claims; every code has a Russian label', () => {
    const c = codes(make([slide(1, 'Лучший спа в Риге')]), 'x', { language: 'ru', forbiddenClaims: 'лучший спа; самый дешёвый' });
    expect(c).toContain('BRAND_FORBIDDEN');
    for (const code of ['MEDICAL_PROMISE', 'PRICE_NOT_SUPPLIED', 'LV_NO_DIACRITICS', 'BRAND_FORBIDDEN', 'DISCOUNT_WITHOUT_SALE', 'FAKE_URGENCY']) expect(ISSUE_LABEL[code]).toBeTruthy();
  });
});
