import { describe, expect, it } from 'vitest';
import { assessCarouselQuality, similarity } from '@/lib/content-core/carousel-quality-gate';
import type { CarouselComposition } from '@/lib/content-core/carousel-composition';

const slide = (number: number, headline: string, body = 'Короткий текст', role = 'benefit', cta?: string) => ({ number, role, copy: { headline, body, ...(cta ? { cta } : {}) }, visual: { strategy: 'typographic' }, claimsToReview: [] });
const make = (slides: ReturnType<typeof slide>[], language: 'ru' | 'lv' | 'en' = 'ru') => ({ version: 1, language, artDirection: 'clean studio light', slides, humanReviewRequired: true }) as unknown as CarouselComposition;
const ok = make([slide(1, 'Как выбрать светильник', 'Три простых шага', 'hook'), slide(2, 'Считайте мощность', 'Не берите с запасом'), slide(3, 'Напишите нам', 'Подберём вместе', 'cta', 'Написать')]);
const caption = 'Выбираем светильник без ошибок. #свет';

describe('assessCarouselQuality', () => {
  it('passes a clean carousel with no issues', () => {
    const report = assessCarouselQuality(ok, caption, { language: 'ru' });
    expect(report.pass).toBe(true);
    expect(report.issues).toEqual([]);
  });
  it('blocks placeholders, an empty caption and an over-long caption', () => {
    expect(assessCarouselQuality(make([slide(1, 'Lorem ipsum dolor')]), caption, { language: 'ru' }).blocked[0]?.code).toBe('PLACEHOLDER_TEXT');
    expect(assessCarouselQuality(ok, '  ', { language: 'ru' }).blocked.map(i => i.code)).toContain('CAPTION_MISSING');
    expect(assessCarouselQuality(ok, 'а'.repeat(2201), { language: 'ru' }).blocked.map(i => i.code)).toContain('CAPTION_TOO_LONG');
  });
  it('blocks invented sales and urgency in ru, lv and en, unless the person supplied them', () => {
    const sale = (head: string, language: 'ru' | 'lv' | 'en') => assessCarouselQuality(make([slide(1, head, 'x text', 'hook'), slide(2, 'Нейтрально')], language), caption, { language });
    expect(sale('Скидка 30% на всё', 'ru').blocked.map(i => i.code)).toContain('DISCOUNT_WITHOUT_SALE');
    expect(sale('Akcija šonedēļ', 'lv').blocked.map(i => i.code)).toContain('DISCOUNT_WITHOUT_SALE');
    expect(sale('Big sale today', 'en').blocked.map(i => i.code)).toContain('DISCOUNT_WITHOUT_SALE');
    expect(sale('Только сегодня', 'ru').blocked.map(i => i.code)).toContain('FAKE_URGENCY');
    expect(sale('Tikai šodien', 'lv').blocked.map(i => i.code)).toContain('FAKE_URGENCY');
    const supplied = assessCarouselQuality(make([slide(1, 'Скидка на светильники', 'x', 'hook')]), caption, { language: 'ru', requestText: 'сделай пост про скидку на светильники' });
    expect(supplied.pass).toBe(true);
    expect(assessCarouselQuality(make([slide(1, 'Скидка', 'x', 'hook')]), caption, { language: 'ru', catalogHasSale: true }).pass).toBe(true);
  });
  it('does not mistake "100% натуральный" for a discount', () => {
    expect(assessCarouselQuality(make([slide(1, 'Состав 100% натуральный', 'x', 'hook')]), caption, { language: 'ru' }).blocked).toEqual([]);
  });
  it('only warns on style problems', () => {
    const long = make([slide(1, 'Откройте для себя наши удивительные возможности освещения', 'x', 'hook'), slide(2, 'Второй слайд')]);
    const report = assessCarouselQuality(long, caption, { language: 'ru' });
    expect(report.pass).toBe(true);
    expect(report.issues.map(i => i.code)).toEqual(expect.arrayContaining(['HEADLINE_LONG', 'GENERIC_HOOK', 'MISSING_CTA']));
  });
  it('flags wrong language and mixed-script words as warnings', () => {
    const lv = assessCarouselQuality(make([slide(1, 'Как выбрать светильник для дома', 'Простые советы по выбору', 'hook')], 'lv'), caption, { language: 'lv' });
    expect(lv.issues.map(i => i.code)).toContain('WRONG_LANGUAGE');
    const mixed = assessCarouselQuality(make([slide(1, 'Светильники', 'x', 'hook')]), caption, { language: 'ru' });
    expect(mixed.issues.map(i => i.code)).not.toContain('MIXED_SCRIPT');
    expect(assessCarouselQuality(make([slide(1, 'Свeтильник', 'x', 'hook')]), caption, { language: 'ru' }).issues.map(i => i.code)).toContain('MIXED_SCRIPT');
  });
  it('detects repeats between slides and against recent carousels', () => {
    const dup = make([slide(1, 'Как выбрать светильник', 'x', 'hook'), slide(2, 'Как выбрать светильник')]);
    expect(assessCarouselQuality(dup, caption, { language: 'ru' }).issues.map(i => i.code)).toContain('INTRA_REPEAT');
    expect(assessCarouselQuality(ok, caption, { language: 'ru', recentHeadlines: ['Как выбрать светильник'] }).blocked.map(i => i.code)).toContain('DUPLICATE_RECENT');
    expect(assessCarouselQuality(ok, caption, { language: 'ru', recentHeadlines: ['Как выбрать светильник дома'] }).pass).toBe(true);
    expect(similarity('abc', '')).toBe(0);
  });
});
