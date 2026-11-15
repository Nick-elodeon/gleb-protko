import { describe, expect, it } from 'vitest';
import { applyExactSlideCopyRevision, carouselTranslationSourceFrom, validateCarouselCompositionForBrief } from '@/lib/content-core/carousel-composition';
import { carouselCompositionPolicy } from '@/lib/content-core/carousel-composition-policy';
import { slideCopyRevisionInstruction } from '@/lib/content-core/revision';

const sourceUrl = 'https://shop.example/products/lamp';
const imageUrl = 'https://cdn.shop.example/lamp.jpg';
const brief = {
  language: 'en',
  brandSnapshot: { kit: null },
  productEvidence: [{ url: sourceUrl, status: 'extracted-unverified', evidence: { images: [imageUrl] } }],
};

function composition(visual: Record<string, unknown> = { strategy: 'catalog-image', prompt: 'Use the supplied catalog image.', sourceUrl, imageUrl }) {
  return {
    version: 1,
    language: 'en',
    artDirection: 'Photorealistic editorial product photography with warm natural light and soft contrast.',
    humanReviewRequired: true,
    slides: [{
      number: 1, role: 'product-detail', copy: { headline: 'Product detail', body: 'Review this extracted product claim.' },
      visual, claimsToReview: [{ text: 'The listed product detail.', provenance: { kind: 'product-evidence', sourceUrl, evidenceStatus: 'extracted-unverified' } }],
    }],
  };
}

describe('carousel composition contract', () => {
  it('keeps house-style copy fields, drops an accent that is not in the headline and guards their numbers', () => {
    const value = composition();
    value.slides[0].copy = { headline: 'Warm light for summer', body: 'Review this extracted product claim.', kicker: 'Outdoor lights', accent: 'summer', cta: 'Visit the store' } as typeof value.slides[0]['copy'];
    const kept = validateCarouselCompositionForBrief(value, brief);
    expect(kept.slides[0].copy).toMatchObject({ kicker: 'Outdoor lights', accent: 'summer', cta: 'Visit the store' });
    value.slides[0].copy = { ...value.slides[0].copy, accent: 'winter' } as typeof value.slides[0]['copy'];
    expect(validateCarouselCompositionForBrief(value, brief).slides[0].copy).not.toHaveProperty('accent');
    value.slides[0].copy = { ...value.slides[0].copy, cta: 'Save 30 now' } as typeof value.slides[0]['copy'];
    expect(() => validateCarouselCompositionForBrief(value, brief)).toThrow('COMPOSITION_UNGROUNDED_NUMERIC_CLAIM');
  });

  it('treats "Слайд N" as a label only on slide N\'s own headline; any other number in it is still a claim', () => {
    const value = composition();
    const set = (headline: string, body = 'Review this extracted product claim.') => { value.slides[0].copy = { headline, body } as typeof value.slides[0]['copy']; return value; };
    expect(() => validateCarouselCompositionForBrief(set('Слайд 1'), brief)).not.toThrow();
    expect(() => validateCarouselCompositionForBrief(set('Слайд 2'), brief)).toThrow('COMPOSITION_UNGROUNDED_NUMERIC_CLAIM');
    expect(() => validateCarouselCompositionForBrief(set('Product detail', 'Слайд 1'), brief)).toThrow('COMPOSITION_UNGROUNDED_NUMERIC_CLAIM');
    expect(() => validateCarouselCompositionForBrief(set('Slide 1 saves 30'), brief)).toThrow('COMPOSITION_UNGROUNDED_NUMERIC_CLAIM');
  });

  it('applies several private exact-copy blocks and lets a newer edit replace the same slide', () => {
    const twoSlides = composition();
    twoSlides.slides.push({
      ...twoSlides.slides[0], number: 2, role: 'benefit',
      copy: { headline: 'Second slide', body: 'Keep this copy unless the user edits it.' },
    });
    const revised = applyExactSlideCopyRevision(twoSlides, [
      slideCopyRevisionInstruction(1, 'First updated headline', 'First exact body.'),
      slideCopyRevisionInstruction(2, 'Second updated headline', 'Second exact body.'),
      slideCopyRevisionInstruction(1, 'Latest first headline', 'Latest first body.'),
    ].join('\n\n'));
    expect(revised.slides.map(item => item.copy)).toEqual([
      { headline: 'Latest first headline', body: 'Latest first body.' },
      { headline: 'Second updated headline', body: 'Second exact body.' },
    ]);
  });

  it.each([
    ['en', 'Make the first slide a text-only cover.'],
    ['ru', 'Сделай обложку только из текста, без фото.'],
    ['lv', 'Izveido pirmo slaidu tikai ar tekstu, bez foto.'],
  ] as const)('allows an explicitly requested non-photo cover (%s)', (language, request) => {
    const textCover = { ...composition({ strategy: 'typographic', prompt: 'Text-only cover.' }), language };
    expect(validateCarouselCompositionForBrief(textCover, {
      ...brief, language, request, compositionPolicy: carouselCompositionPolicy(language),
    })).toEqual(textCover);
  });

  it.each(['en', 'ru', 'lv'] as const)('requires a product/context image on the default cover (%s)', language => {
    const textCover = { ...composition({ strategy: 'typographic', prompt: 'Decorative editorial typography.' }), language };
    expect(() => validateCarouselCompositionForBrief(textCover, {
      ...brief, language, request: 'Show how this product improves a small room.', compositionPolicy: carouselCompositionPolicy(language),
    })).toThrow('COMPOSITION_COVER_VISUAL_REQUIRED');
  });

  it('does not mistake a request against text-only covers for permission to use one', () => {
    const textCover = composition({ strategy: 'typographic', prompt: 'Decorative editorial typography.' });
    expect(() => validateCarouselCompositionForBrief(textCover, {
      ...brief, request: 'Do not make a text-only cover; use a product photo.', compositionPolicy: carouselCompositionPolicy('en'),
    })).toThrow('COMPOSITION_COVER_VISUAL_REQUIRED');
    expect(validateCarouselCompositionForBrief(textCover, {
      ...brief, request: 'Do not ask questions. Make the first slide a text-only cover.', compositionPolicy: carouselCompositionPolicy('en'),
    })).toEqual(textCover);
  });

  it('keeps old composition-policy snapshots compatible', () => {
    const textCover = composition({ strategy: 'typographic', prompt: 'Editorial typography.' });
    expect(validateCarouselCompositionForBrief(textCover, { ...brief, compositionPolicy: { ...carouselCompositionPolicy('en'), version: 3, instructions: carouselCompositionPolicy('en').instructions.slice(0, -11) } })).toEqual(textCover);
  });

  it('accepts catalog images and product claims only when they match the reviewed evidence', () => {
    expect(validateCarouselCompositionForBrief(composition(), brief)).toEqual(composition());
  });

  it('validates a translated version while preserving slide structure, product image and claim provenance', () => {
    const original = composition();
    const source = carouselTranslationSourceFrom(original as never, 'Caption in the source language.');
    const translated = structuredClone(original);
    translated.language = 'ru';
    translated.slides[0].copy = { headline: 'Товар крупным планом', body: 'Проверенный товарный факт.' };
    translated.slides[0].claimsToReview[0].text = 'Факт о товаре нужно проверить.';
    expect(validateCarouselCompositionForBrief(translated, { ...brief, language: 'ru', revisionSource: source }, 'Подпись на русском языке.')).toEqual(translated);
    const changedDirection = structuredClone(translated);
    changedDirection.artDirection = 'Flat editorial illustration with a limited pastel palette and clean shapes.';
    expect(() => validateCarouselCompositionForBrief(changedDirection, { ...brief, language: 'ru', revisionSource: source })).toThrow('COMPOSITION_TRANSLATION_STRUCTURE_MISMATCH');
    const changed = structuredClone(translated);
    changed.slides[0].visual.imageUrl = 'https://cdn.shop.example/another.jpg';
    expect(() => validateCarouselCompositionForBrief(changed, { ...brief, language: 'ru', revisionSource: source })).toThrow('COMPOSITION_TRANSLATION_STRUCTURE_MISMATCH');
  });

  it('rejects numerical product claims absent from both the request and reviewed page evidence', () => {
    const output = composition();
    output.slides[0].copy.body = 'Warm white light at 2700–3000 K.';
    output.slides[0].claimsToReview[0] = {
      text: 'Warm white light at 2700–3000 K.',
      provenance: { kind: 'product-evidence', sourceUrl, evidenceStatus: 'extracted-unverified' },
    };
    expect(() => validateCarouselCompositionForBrief(output, brief)).toThrow('COMPOSITION_UNGROUNDED_NUMERIC_CLAIM');
  });

  it('allows numbers supplied in the brief and numbers literally present in cited evidence', () => {
    const userOutput = composition();
    userOutput.slides[0].copy.body = 'Only €65 this week.';
    expect(validateCarouselCompositionForBrief(userOutput, { ...brief, request: 'One option costs €65.' })).toEqual(userOutput);

    const evidenceOutput = composition();
    evidenceOutput.slides[0].copy.body = '40 W power.';
    evidenceOutput.slides[0].claimsToReview[0].text = '40 W power';
    const evidenceBrief = {
      ...brief,
      productEvidence: [{ ...brief.productEvidence[0], evidence: { ...brief.productEvidence[0].evidence, description: 'Rated at 40 W.' } }],
    };
    expect(validateCarouselCompositionForBrief(evidenceOutput, evidenceBrief)).toEqual(evidenceOutput);
  });

  it('guards numeric claims in the caption as well as slide text', () => {
    expect(() => validateCarouselCompositionForBrief(composition(), brief, 'Just 19.99 today!')).toThrow('COMPOSITION_UNGROUNDED_NUMERIC_CLAIM');
  });

  it.each([
    ['lv', 'Bez odiem'],
    ['ru', 'Без комаров'],
    ['en', 'No mosquitoes'],
  ] as const)('flags unsupported absolute outcome wording for human review (%s)', (language, phrase) => {
    const output = { ...composition(), language, slides: [{ ...composition().slides[0], copy: { headline: phrase, body: '' } }] };
    const result = validateCarouselCompositionForBrief(output, { ...brief, language });
    expect(result.slides[0].claimsToReview).toContainEqual({ text: phrase, provenance: { kind: 'generated-claim' } });
  });

  it('also flags high-risk wording found only in the publication caption', () => {
    const result = validateCarouselCompositionForBrief(composition(), brief, 'No mosquitoes at your summer table.');
    expect(result.slides[0].claimsToReview).toContainEqual({ text: 'No mosquitoes', provenance: { kind: 'generated-claim' } });
  });

  it('does not flag ordinary descriptive copy with no high-risk outcome wording', () => {
    expect(validateCarouselCompositionForBrief(composition(), brief).slides[0].claimsToReview)
      .not.toContainEqual(expect.objectContaining({ provenance: { kind: 'generated-claim' } }));
  });

  it('rejects an image URL that was not present in the reviewed source snapshot', () => {
    expect(() => validateCarouselCompositionForBrief(composition({ strategy: 'catalog-image', prompt: 'Use this image.', sourceUrl, imageUrl: 'https://cdn.attacker.test/fake.jpg' }), brief)).toThrow('COMPOSITION_IMAGE_NOT_IN_REVIEWED_EVIDENCE');
  });

  it('rejects product claims that cite a source outside the reviewed snapshot', () => {
    const output = composition();
    output.slides[0].claimsToReview[0].provenance.sourceUrl = 'https://attacker.test/product';
    expect(() => validateCarouselCompositionForBrief(output, brief)).toThrow('COMPOSITION_CLAIM_SOURCE_NOT_IN_REVIEWED_EVIDENCE');
  });

  it('rejects non-HTTPS source references before they can become links', () => {
    expect(() => validateCarouselCompositionForBrief(composition({ strategy: 'catalog-image', prompt: 'Use this image.', sourceUrl: 'javascript:alert(1)', imageUrl }), brief)).toThrow();
  });

  it('requires generated context scenes not to depict an exact product', () => {
    expect(() => validateCarouselCompositionForBrief(composition({ strategy: 'generated-context', prompt: 'A warm room.', depictsExactProduct: true }), brief)).toThrow();
  });

  it('accepts a contextual scene only when its product reference is the exact reviewed source-image pair', () => {
    const visual = { strategy: 'generated-context', prompt: 'A herringbone floor in a bright interior.', depictsExactProduct: false, referenceProduct: { sourceUrl, imageUrl } };
    expect(validateCarouselCompositionForBrief(composition(visual), brief)).toEqual(composition(visual));
    expect(() => validateCarouselCompositionForBrief(composition({ ...visual, referenceProduct: { sourceUrl, imageUrl: 'https://cdn.attacker.test/floor.jpg' } }), brief)).toThrow('COMPOSITION_IMAGE_NOT_IN_REVIEWED_EVIDENCE');
    expect(() => validateCarouselCompositionForBrief(composition({ ...visual, referenceProduct: { sourceUrl: 'https://shop.example/another-product', imageUrl } }), brief)).toThrow('COMPOSITION_IMAGE_NOT_IN_REVIEWED_EVIDENCE');
  });

  it('rejects skipped slide numbers, language mismatches and missing brand-kit provenance', () => {
    const skipped = composition();
    skipped.slides[0].number = 2;
    expect(() => validateCarouselCompositionForBrief(skipped, brief)).toThrow();
    expect(() => validateCarouselCompositionForBrief({ ...composition(), language: 'lv' }, brief)).toThrow('COMPOSITION_LANGUAGE_MISMATCH');
    const withKitClaim = composition();
    (withKitClaim.slides[0].claimsToReview[0] as { provenance: unknown }).provenance = { kind: 'brand-kit' };
    expect(() => validateCarouselCompositionForBrief(withKitClaim, brief)).toThrow('COMPOSITION_BRAND_KIT_SOURCE_UNAVAILABLE');
  });
});

describe('catalog numbers and step kickers', () => {
  const catalogBrief = {
    ...brief, brandSnapshot: { kit: { colors: [] } },
    catalogContext: { capturedAt: '2026-11-15T00:00:00.000Z', items: [
      { name: 'Lampa Nord', currency: 'EUR', priceCents: 249, oldPriceCents: 399, saleEndsAt: '2026-12-01', discountPercent: 38 },
      { name: 'Lampa Sud', currency: 'EUR', priceCents: 1200 },
    ] },
  };
  const priced = (body: string, claim: string) => {
    const value = composition();
    value.slides[0].copy.body = body;
    value.slides[0].claimsToReview = [{ text: claim, provenance: { kind: 'brand-kit' } as never }];
    return value;
  };
  it('accepts a confirmed price, old price and discount next to the same product', () => {
    expect(() => validateCarouselCompositionForBrief(priced('Lampa Nord now 2,49 € instead of 3.99 €, -38%.', 'Lampa Nord — 2,49 €, 3,99 €, -38%'), catalogBrief)).not.toThrow();
    expect(() => validateCarouselCompositionForBrief(priced('Lampa Sud for 12 €.', 'Lampa Sud — 12.00 €'), catalogBrief)).not.toThrow();
  });
  it('rejects a catalog price borrowed by another product, an unconfirmed price and a missing claim', () => {
    expect(() => validateCarouselCompositionForBrief(priced('Lampa Sud for 2,49 €.', 'Lampa Sud — 2,49 €'), catalogBrief)).toThrow('COMPOSITION_UNGROUNDED_NUMERIC_CLAIM');
    expect(() => validateCarouselCompositionForBrief(priced('Lampa Nord for 1,99 €.', 'Lampa Nord — 1,99 €'), catalogBrief)).toThrow('COMPOSITION_UNGROUNDED_NUMERIC_CLAIM');
    const unclaimed = composition();
    unclaimed.slides[0].copy.body = 'Lampa Nord for 2,49 €.';
    expect(() => validateCarouselCompositionForBrief(unclaimed, catalogBrief)).toThrow('COMPOSITION_UNGROUNDED_NUMERIC_CLAIM');
    expect(() => validateCarouselCompositionForBrief(priced('Lampa Nord for 2,49 €.', 'Lampa Nord — 2,49 €'), brief)).toThrow();
  });
  it('allows a step label in a kicker and 24/7, but no other bare numbers', () => {
    const value = composition();
    value.slides[0].copy = { ...value.slides[0].copy, kicker: 'Совет 1', body: 'Support 24/7 for every order.' } as typeof value.slides[0]['copy'];
    expect(() => validateCarouselCompositionForBrief(value, brief)).not.toThrow();
    value.slides[0].copy = { ...value.slides[0].copy, kicker: 'Tip 7' } as typeof value.slides[0]['copy'];
    expect(() => validateCarouselCompositionForBrief(value, brief)).toThrow('COMPOSITION_UNGROUNDED_NUMERIC_CLAIM');
    value.slides[0].copy = { ...value.slides[0].copy, kicker: 'Only 5 left' } as typeof value.slides[0]['copy'];
    expect(() => validateCarouselCompositionForBrief(value, brief)).toThrow('COMPOSITION_UNGROUNDED_NUMERIC_CLAIM');
  });
});
