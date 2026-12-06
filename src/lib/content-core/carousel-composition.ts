import { z } from 'zod';
import { carouselCompositionPolicySchema } from './carousel-composition-policy';
import { deriveSlideAlt } from './carousel-alt-text';

const httpsUrl = z.string().url().refine(value => new URL(value).protocol === 'https:', 'Only HTTPS source references are allowed.');
const claimProvenance = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('product-evidence'), sourceUrl: httpsUrl, evidenceStatus: z.literal('extracted-unverified') }).strict(),
  z.object({ kind: z.literal('user-request') }).strict(),
  z.object({ kind: z.literal('brand-kit') }).strict(),
  z.object({ kind: z.literal('generated-claim') }).strict(),
]);

const reviewedProductImage = z.object({
  strategy: z.literal('catalog-image'),
  prompt: z.string().trim().min(1).max(1200),
  sourceUrl: httpsUrl,
  imageUrl: httpsUrl,
}).strict();

const generatedContext = z.object({
  strategy: z.literal('generated-context'),
  prompt: z.string().trim().min(1).max(1200),
  depictsExactProduct: z.literal(false),
  referenceProduct: z.object({ sourceUrl: httpsUrl, imageUrl: httpsUrl }).strict().optional(),
}).strict();

const typographic = z.object({
  strategy: z.literal('typographic'),
  prompt: z.string().trim().min(1).max(1200),
}).strict();

const infographic = z.object({
  strategy: z.literal('infographic'),
  prompt: z.string().trim().min(1).max(1200),
}).strict();

const slide = z.object({
  number: z.number().int().min(1).max(20),
  role: z.enum(['hook', 'problem', 'benefit', 'product-detail', 'comparison', 'objection', 'use-case', 'cta']),
  copy: z.object({
    headline: z.string().trim().min(1).max(180), body: z.string().trim().max(1200),
    /** Small line above the headline (topic or category); the brand name is used when absent. */
    kicker: z.string().trim().min(1).max(60).optional(),
    /** Word or short phrase from the headline drawn in the brand accent colour. */
    accent: z.string().trim().min(1).max(60).optional(),
    /** Short button label, normally only on the closing slide. */
    cta: z.string().trim().min(1).max(40).optional(),
    /** Alt text for the published image; derived locally from the copy when absent, editable by the person. */
    alt: z.string().trim().min(1).max(300).optional(),
  }).strict(),
  visual: z.discriminatedUnion('strategy', [reviewedProductImage, generatedContext, typographic, infographic]),
  claimsToReview: z.array(z.object({ text: z.string().trim().min(1).max(500), provenance: claimProvenance }).strict()).max(24),
}).strict();

/** Provider-neutral storyboard; product assertions are explicitly source-attributed and always reviewed by a person. */
export const carouselComposition = z.object({
  version: z.literal(1),
  language: z.enum(['lv', 'ru', 'en']),
  // Optional only for backward-compatible reads of pre-art-direction archives.
  artDirection: z.string().trim().min(12).max(500).optional(),
  slides: z.array(slide).min(1).max(20),
  humanReviewRequired: z.literal(true),
}).strict().superRefine((composition, context) => {
  composition.slides.forEach((item, index) => {
    if (item.number !== index + 1) context.addIssue({ code: 'custom', path: ['slides', index, 'number'], message: 'Slide numbers must be contiguous and ordered.' });
  });
});

export type CarouselComposition = z.infer<typeof carouselComposition>;

// Compact, server-owned source snapshot used only when a user requests a
// localized carousel version. It preserves the authored copy and slide arc
// without sending old prompts or media binaries back as instructions.
export const carouselTranslationSource = z.object({
  language: z.enum(['lv', 'ru', 'en']),
  artDirection: z.string().trim().min(12).max(500).optional(),
  caption: z.string().max(6_000),
  slides: z.array(z.object({
    number: z.number().int().min(1).max(20),
    role: slide.shape.role,
    headline: z.string().max(180),
    body: z.string().max(1_200),
    kicker: z.string().max(60).optional(), accent: z.string().max(60).optional(), cta: z.string().max(40).optional(),
    visualStrategy: z.enum(['catalog-image', 'generated-context', 'typographic', 'infographic']),
    visualSource: z.object({ sourceUrl: httpsUrl, imageUrl: httpsUrl }).strict().optional(),
    claimsToReview: z.array(z.object({ text: z.string().max(500), provenance: claimProvenance }).strict()).max(24),
  }).strict()).min(1).max(20),
}).strict().superRefine((source, context) => {
  source.slides.forEach((item, index) => {
    if (item.number !== index + 1) context.addIssue({ code: 'custom', path: ['slides', index, 'number'], message: 'Slide numbers must be contiguous and ordered.' });
  });
});
export type CarouselTranslationSource = z.infer<typeof carouselTranslationSource>;

export function carouselTranslationSourceFrom(composition: CarouselComposition, caption: string): CarouselTranslationSource {
  return carouselTranslationSource.parse({
    language: composition.language,
    ...(composition.artDirection ? { artDirection: composition.artDirection } : {}),
    caption,
    slides: composition.slides.map(item => ({
      number: item.number,
      role: item.role,
      headline: item.copy.headline,
      body: item.copy.body,
      ...(item.copy.kicker ? { kicker: item.copy.kicker } : {}),
      ...(item.copy.accent ? { accent: item.copy.accent } : {}),
      ...(item.copy.cta ? { cta: item.copy.cta } : {}),
      visualStrategy: item.visual.strategy,
      ...('sourceUrl' in item.visual ? { visualSource: { sourceUrl: item.visual.sourceUrl, imageUrl: item.visual.imageUrl } }
        : item.visual.strategy === 'generated-context' && item.visual.referenceProduct ? { visualSource: item.visual.referenceProduct } : {}),
      claimsToReview: item.claimsToReview,
    })),
  });
}

/** A translation may localize copy, but must not silently rewrite the carousel's structure or product sources. */
export function validateCarouselTranslationStructure(value: CarouselComposition, sourceValue: CarouselTranslationSource) {
  const source = carouselTranslationSource.parse(sourceValue);
  if (value.language === source.language || value.slides.length !== source.slides.length) throw new Error('COMPOSITION_TRANSLATION_STRUCTURE_MISMATCH');
  if (source.artDirection && value.artDirection !== source.artDirection) throw new Error('COMPOSITION_TRANSLATION_STRUCTURE_MISMATCH');
  for (const [index, output] of value.slides.entries()) {
    const original = source.slides[index];
    if (!original || output.number !== original.number || output.role !== original.role || output.visual.strategy !== original.visualStrategy || output.claimsToReview.length !== original.claimsToReview.length) {
      throw new Error('COMPOSITION_TRANSLATION_STRUCTURE_MISMATCH');
    }
    if (original.visualSource) {
      const sourceMatches = output.visual.strategy === 'catalog-image'
        ? output.visual.sourceUrl === original.visualSource.sourceUrl && output.visual.imageUrl === original.visualSource.imageUrl
        : output.visual.strategy === 'generated-context' && output.visual.referenceProduct?.sourceUrl === original.visualSource.sourceUrl && output.visual.referenceProduct.imageUrl === original.visualSource.imageUrl;
      if (!sourceMatches) throw new Error('COMPOSITION_TRANSLATION_STRUCTURE_MISMATCH');
    }
    for (const [claimIndex, claim] of output.claimsToReview.entries()) {
      if (JSON.stringify(claim.provenance) !== JSON.stringify(original.claimsToReview[claimIndex]?.provenance)) throw new Error('COMPOSITION_TRANSLATION_STRUCTURE_MISMATCH');
    }
  }
  return value;
}

const exactSlideCopyRevisionSchema = z.object({
  slideNumber: z.number().int().min(1).max(20),
  headline: z.string().trim().min(1).max(180),
  body: z.string().trim().max(1200),
}).strict();

/** Apply UI-entered copy verbatim after provider composition, before rendering the version. */
export function applyExactSlideCopyRevision(value: unknown, instructions?: string): CarouselComposition {
  const composition = carouselComposition.parse(value);
  if (!instructions) return composition;
  const blocks = [...instructions.matchAll(/<social-assist-exact-slide-copy-v1>\s*([\s\S]*?)\s*<\/social-assist-exact-slide-copy-v1>/gu)];
  if (!blocks.length) return composition;
  if (blocks.length > 20) throw new Error('COMPOSITION_REVISION_COPY_BLOCK_INVALID');
  const revisions = new Map<number, z.infer<typeof exactSlideCopyRevisionSchema>>();
  for (const block of blocks) {
    let revision: z.infer<typeof exactSlideCopyRevisionSchema>;
    try { revision = exactSlideCopyRevisionSchema.parse(JSON.parse(block[1])); }
    catch { throw new Error('COMPOSITION_REVISION_COPY_BLOCK_INVALID'); }
    if (!composition.slides.some(item => item.number === revision.slideNumber)) throw new Error('COMPOSITION_REVISION_SLIDE_NOT_FOUND');
    // A newer edit to the same slide replaces its earlier staged copy.
    revisions.set(revision.slideNumber, revision);
  }
  return carouselComposition.parse({
    ...composition,
    slides: composition.slides.map(item => revisions.has(item.number)
      ? { ...item, copy: withoutStaleAccent(copyAfterRevision(item.copy, revisions.get(item.number)!)) }
      : item),
  });
}

/** New headline and body; an alt text that was only derived from the old copy is derived again later. */
function copyAfterRevision(copy: CarouselComposition['slides'][number]['copy'], revision: { headline: string; body: string }) {
  const { alt, ...rest } = copy;
  return { ...rest, headline: revision.headline, body: revision.body, ...(alt && alt !== deriveSlideAlt(copy) ? { alt } : {}) };
}

function words(value: string) {
  return value.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** An accent must name words of its own headline; a stale or invented one is dropped, not shown. */
function withoutStaleAccent<T extends { headline: string; accent?: string }>(copy: T): T {
  if (!copy.accent) return copy;
  const headline = new Set(words(copy.headline));
  if (words(copy.accent).every(word => headline.has(word))) return copy;
  const { accent: _drop, ...rest } = copy;
  void _drop;
  return rest as T;
}

function numericTokens(value: string) {
  const withoutUrls = value.replace(/https?:\/\/\S+/giu, ' ').replace(/(?<![\p{L}\p{N}])24\s*\/\s*7(?![\p{N}])/gu, ' ');
  return [...withoutUrls.matchAll(/(?<![\p{L}\p{N}])\d+(?:[.,]\d+)?/gu)]
    .map(match => match[0].replace(',', '.'));
}

function evidenceText(source: { evidence?: { title?: string | null; description?: string | null; offers?: Array<{ price?: string | null }> } }) {
  return [source.evidence?.title, source.evidence?.description, ...(source.evidence?.offers ?? []).map(offer => offer.price)]
    .filter(Boolean).join(' ');
}

/**
 * CQ-1 round 2: the person asks for no pictures in the whole carousel («только текст, без фото», «bez foto», «no photos»). The cover is not an exception:
 * the cover rule «slide 1 has a picture» yields to a direct request. A request that names one slide («последний слайд без фото», «last slide without a photo»)
 * or the cover alone is not this: it is handled per slide, and an opposite wish («не надо без фото», «do not … no photos») never counts.
 */
export function explicitlyRequestsNoPictures(value: string) {
  // «фото» as a word or its plural forms: not «фотошоп», «фотограф», «фотосессия».
  const photo = '(?:фото(?![\\p{L}])|фотографи(?:и|й|ями|ях|ям)(?![\\p{L}])|изображени\\p{L}*|картинк\\p{L}*|иллюстраци\\p{L}*|визуал\\p{L}*|(?:photos?|pictures?|images?|visuals?|illustrations?)(?![\\p{L}])|foto(?![\\p{L}])|attēl\\p{L}*|vizuāl\\p{L}*|ilustrācij\\p{L}*)';
  const none = new RegExp(`(?:без\\s+${photo}|только\\s+(?:из\\s+)?текст(?:а|ом)?(?![\\p{L}])|(?:text|type)[- ]only|(?:no|without)\\s+(?:any\\s+)?${photo}|only\\s+text|bez\\s+${photo}|tikai\\s+(?:ar\\s+)?tekst\\p{L}*)`, 'iu');
  // one slide, a role of a slide, a part of the post, or a kind of picture: not the whole carousel
  const oneSlide = /(?:cover|opening|first|last|closing|final|slide\s*(?:no\.?\s*)?\d|\d\s*-?\s*(?:й|я|го|ой|ом)?\s*слайд|слайд\p{L}*\s*(?:№|#)?\s*\d|обложк\p{L}*|перв\p{L}*|последн\p{L}*|заключительн\p{L}*|финальн\p{L}*|vāk\p{L}*|pirm\p{L}*|pēdēj\p{L}*|noslēdz\p{L}*|slaid\p{L}*\s*\d)/iu;
  const role = /(?<![\p{L}])(?:cta|call[- ]to[- ]action|caption|hashtag|people|person|faces?|rest|others?|except|кроме|людей|paraksts|izņemot)(?![\p{L}])|(?<![\p{L}])(?:призыв|действи|отзыв|цитат|подпис|хэштег|хештег|люд|лиц|человек|остальн|atsauksm|aicinājum|parakst|cilvēk|pārējā)\p{L}*/iu;
  const withPhotos = new RegExp(`(?:(?:^|[^\\p{L}])с\\s+${photo}|with\\s+(?:the\\s+)?${photo}|(?:^|[^\\p{L}])ar\\s+${photo})`, 'iu');
  const against = /(?<![\p{L}])(?:do\s+not|don't|avoid|not|не|nevajag|neveido|nē)(?![\p{L}])[^.!?\n]{0,30}$/iu;
  // Explicit whole-carousel scope, or a phrase that stands alone. Any other word around it (a preposition, an end of the post, a group of people) narrows it to a part.
  const wholeScope = /(?:карусел\p{L}*|все\s+слайд\p{L}*|(?:на|во?)\s+всех\s+слайд\p{L}*|целиком|весь\s+пост|whole|entire|all\s+(?:the\s+)?slides|visi\s+slaid\p{L}*|visa\s+karuseļ\p{L}*|karuseļ\p{L}*)/iu;
  const narrowing = /(?<![\p{L}])(?:для|в|во|на|с|со|к|по|о|об|от|у|about|финал\p{L}*|конц\p{L}*|начал\p{L}*|end|ending|start|beginning|of|for|in|on|at|with|to|from|team|staff|слайд\p{L}*|slide\p{L}*|цен\p{L}*|price\p{L}*|priekš|uz|ar|no|par|galā|beigās|sākumā|komand\p{L}*|slaid\p{L}*|cen\p{L}*)(?![\p{L}])/iu;
  const text = value.toLocaleLowerCase();
  if (withPhotos.test(text)) return false;
  return text.split(/[.!?;\n,]+/u).some(segment => {
    const found = none.exec(segment);
    if (!found || oneSlide.test(segment) || role.test(segment) || against.test(segment.slice(0, found.index))) return false;
    if (wholeScope.test(segment)) return !narrowing.test(segment.replace(wholeScope, ' ').replace(none, ' '));
    // Standalone phrase: any word right after it («без фото продукции», «no photos of staff») narrows it to a part, except politeness and emphasis.
    const after = segment.slice(found.index + found[0].length).trim();
    if (after && !/^(?:(?:пожалуйста|вообще|совсем|please|at all|just|lūdzu|vispār)\s*)+$/iu.test(after)) return false;
    return !narrowing.test(segment.replace(none, ' ').replace(/(?:пожалуйста|вообще|совсем|please|at all|just|lūdzu|vispār)/giu, ' '));
  });
}

function explicitlyRequestsNonVisualCover(value: string) {
  const clauses = value.toLocaleLowerCase().split(/[.!?;\n]+/u);
  const cover = '(?:cover|opening slide|first slide|обложк\\p{L}*|перв\\p{L}*\\s+слайд\\p{L}*|vāks|pirm\\p{L}*\\s+slaid\\p{L}*)';
  const nonVisual = '(?:text[- ]only|typographic|abstract|только\\s+текст|без\\s+(?:фото|изображени\\p{L}*|картинк\\p{L}*|визуал\\p{L}*)|типографическ\\p{L}*|абстрактн\\p{L}*|tikai(?:\\s+\\p{L}+){0,2}\\s+tekst\\p{L}*|bez\\s+(?:foto|attēl\\p{L}*|vizuāl\\p{L}*)|tipogrāfisk\\p{L}*|abstrakt\\p{L}*)';
  const positiveDirective = '(?:make|create|use|want|сделай|создай|хочу|нужн\\p{L}*|используй|пусть\\s+будет|veido|izveido|vēlos|vajag|izmanto|lai\\s+ir)';
  const intentPattern = new RegExp(`${positiveDirective}[^.!?\\n]{0,70}${cover}[^.!?\\n]{0,45}${nonVisual}|${positiveDirective}[^.!?\\n]{0,70}${nonVisual}[^.!?\\n]{0,45}${cover}|${cover}[^.!?\\n]{0,35}${nonVisual}|${nonVisual}[^.!?\\n]{0,35}${cover}`, 'iu');
  const negativePattern = /(?:\b(?:do\s+not|don't|avoid|не\s+(?:делай|создавай|используй|хочу|нужн\p{L}*)|не\s+надо|nevajag|neveido|nevēlos)\b)[^.!?\n]{0,70}(?:cover|opening slide|first slide|обложк\p{L}*|перв\p{L}*\s+слайд\p{L}*|vāks|pirm\p{L}*\s+slaid\p{L}*|text[- ]only|typographic|abstract|только\s+текст|без\s+(?:фото|изображени\p{L}*|картинк\p{L}*|визуал\p{L}*)|типографическ\p{L}*|абстрактн\p{L}*|tikai\s+tekst\p{L}*|bez\s+(?:foto|attēl\p{L}*|vizuāl\p{L}*)|tipogrāfisk\p{L}*|abstrakt\p{L}*)/iu;

  return clauses.some(clause => intentPattern.test(clause) && !negativePattern.test(clause));
}

// A narrow, language-aware backstop for outcome/guarantee wording found in a real QA draft.
// This is not a semantic fact-checker: it surfaces known high-risk formulations for human review.
const highRiskClaimPatterns = [
  /(?<![\p{L}])bez\s+(?:visiem\s+)?odiem(?![\p{L}])/giu,
  /(?<![\p{L}])nevien(?:a|s)\s+od(?:a|as)(?![\p{L}])/giu,
  /(?<![\p{L}])iznīcin\p{L}*/giu,
  /(?<![\p{L}])efektīv\p{L}*/giu,
  /(?<![\p{L}])garant\p{L}*/giu,
  /(?<!\d)100\s*%(?!\d)/giu,
  /(?<![\p{L}])без\s+комар(?:ов|а)(?![\p{L}])/giu,
  /(?<![\p{L}])ни\s+одного\s+комара(?![\p{L}])/giu,
  /(?<![\p{L}])уничтож\p{L}*/giu,
  /(?<![\p{L}])эффективн\p{L}*/giu,
  /(?<![\p{L}])гарант\p{L}*/giu,
  /(?<!\d)100\s*%(?!\d)/giu,
  /(?<![\p{L}])(?:no\s+mosquitoes|mosquito[- ]free)(?![\p{L}])/giu,
  /(?<![\p{L}])(?:kills?|eliminates?)(?![\p{L}])/giu,
  /(?<![\p{L}])(?:effectively|efficiently|guaranteed|guarantees?|complete\s+protection)(?![\p{L}])/giu,
  /(?<!\d)100\s*%(?!\d)/giu,
];

function flagHighRiskClaims(composition: CarouselComposition, caption: string): CarouselComposition {
  return {
    ...composition,
    slides: composition.slides.map((item, index) => {
      const textToScan = [item.copy.headline, item.copy.body, item.copy.kicker ?? '', item.copy.cta ?? '', ...(index === 0 ? [caption] : [])];
      const flagged = new Set<string>();
      for (const text of textToScan) {
        for (const pattern of highRiskClaimPatterns) {
          // Regex instances with the global flag are stateful; reset for each field.
          pattern.lastIndex = 0;
          for (const match of text.matchAll(pattern)) flagged.add(match[0]);
        }
      }
      const existing = new Set(item.claimsToReview.map(claim => claim.text.toLocaleLowerCase()));
      const additions = [...flagged]
        .filter(text => !existing.has(text.toLocaleLowerCase()))
        .map(text => ({ text, provenance: { kind: 'generated-claim' as const } }));
      return additions.length ? { ...item, claimsToReview: [...item.claimsToReview, ...additions].slice(0, 24) } : item;
    }),
  };
}

/** Reject numerical copy not grounded in the brief or exact reviewed product evidence. */
type CatalogNumbersItem = { name: string; priceCents?: number; oldPriceCents?: number; discountPercent?: number };
const foldName = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase().replace(/\s+/gu, ' ').trim();
/** Numbers a confirmed catalog item allows in copy: its price, its confirmed old price and its derived discount. */
function catalogItemNumbers(item: CatalogNumbersItem) {
  return [item.priceCents, item.oldPriceCents].filter((cents): cents is number => typeof cents === 'number').map(cents => cents / 100)
    .concat(typeof item.discountPercent === 'number' ? [item.discountPercent] : []);
}
/** "Tip 1", "Совет 2", "Solis 3": a step counter in a kicker is structure, not a factual claim. */
const STEP_KICKER = /^\s*(?:tip|step|part|совет|шаг|часть|padoms|solis|daļa)\s*(\d{1,2})\s*(?:\/\s*(\d{1,2}))?\s*[.:–—-]?\s*$/iu;

function assertNumbersGrounded(composition: CarouselComposition, caption: string, brief: {
  request?: string; plan?: string; productNotes?: string; referenceNames?: string[];
  productEvidence?: Array<{ url: string; status: string; evidence?: { title?: string | null; description?: string | null; offers?: Array<{ price?: string | null }> } }>;
  catalogContext?: { items?: CatalogNumbersItem[] };
}) {
  const catalogItems = (brief.catalogContext?.items ?? []).map(item => ({ name: foldName(item.name), numbers: catalogItemNumbers(item) })).filter(item => item.name && item.numbers.length);
  /** A catalog number counts only next to that same product's name (in the claim or on the slide), never borrowed from another item. */
  const catalogSourced = (number: string, slide: CarouselComposition['slides'][number] | undefined) => {
    if (!slide || !catalogItems.length) return false;
    const value = Number(number);
    const owners = catalogItems.filter(item => item.numbers.some(allowed => Math.abs(allowed - value) < 0.005));
    if (!owners.length) return false;
    const slideText = foldName([slide.copy.headline, slide.copy.body, slide.copy.kicker ?? ''].join(' '));
    return slide.claimsToReview.some(claim => claim.provenance.kind === 'brand-kit' && numericTokens(claim.text).some(token => Math.abs(Number(token) - value) < 0.005)
      && owners.some(owner => foldName(claim.text).includes(owner.name) || slideText.includes(owner.name)));
  };
  const userProvidedText = [brief.request, brief.plan, brief.productNotes, ...(brief.referenceNames ?? [])].filter(Boolean).join(' ');
  const userNumbers = new Set(numericTokens(userProvidedText));
  const sources = new Map((brief.productEvidence ?? [])
    .filter(source => source.status === 'extracted-unverified')
    .map(source => [source.url, new Set(numericTokens(evidenceText(source)))]));
  const visibleFields = composition.slides.flatMap((item, index) => [
    { text: item.copy.headline, slide: item, label: `slide ${index + 1} headline` },
    { text: item.copy.body, slide: item, label: `slide ${index + 1} body` },
    { text: item.copy.kicker ?? '', slide: item, label: `slide ${index + 1} kicker` },
    { text: item.copy.cta ?? '', slide: item, label: `slide ${index + 1} cta` },
  ]).concat([{ text: caption, slide: composition.slides[0], label: 'caption' }]);

  const slideCount = composition.slides.length;
  for (const field of visibleFields) {
    const step = field.label.endsWith('kicker') ? STEP_KICKER.exec(field.text) : null;
    if (step && Number(step[1]) >= 1 && Number(step[1]) <= slideCount && (!step[2] || Number(step[2]) <= slideCount)) continue;
    // "Слайд 3" on slide 3 is the neutral label of a slide the person left without a headline (builder), not a claim.
    const label = /^(?:Слайд|Slide|Slaids) (\d{1,2})$/u.exec(field.text.trim());
    if (label && field.label.endsWith('headline') && field.slide?.number === Number(label[1])) continue;
    for (const number of numericTokens(field.text)) {
      if (userNumbers.has(number)) continue;
      if (catalogSourced(number, field.slide)) continue;
      const sourced = field.slide?.claimsToReview.some(claim => {
        if (claim.provenance.kind !== 'product-evidence' || !numericTokens(claim.text).includes(number)) return false;
        return sources.get(claim.provenance.sourceUrl)?.has(number) ?? false;
      });
      if (!sourced) throw new Error('COMPOSITION_UNGROUNDED_NUMERIC_CLAIM');
    }
  }
}

/** Enforce that citations and catalog images resolve only to the exact reviewed brief snapshot. */
export function validateCarouselCompositionForBrief(value: unknown, briefValue: unknown, caption = '') {
  const composition = carouselComposition.parse(value);
  const brief = z.object({
    request: z.string().optional(), plan: z.string().optional(), revisionInstructions: z.string().optional(),
    revisionSource: carouselTranslationSource.optional(),
    compositionPolicy: carouselCompositionPolicySchema.optional(),
    language: z.enum(['lv', 'ru', 'en']).optional(),
    /** A hand-built canvas carousel: its pictures are the person's own photos, so no picture cover is required. */
    canvasDoc: z.unknown().optional(),
    /** CQ-1 round 3b: slides (1-based) that are text slides only because their picture could not be made now. A missing cover picture is then no fault of the plan. */
    picturesMissing: z.array(z.number().int().min(1).max(20)).max(20).optional().catch(undefined),
    brandSnapshot: z.object({ kit: z.unknown().nullable().optional() }).passthrough().optional(),
    productEvidence: z.array(z.object({
      url: z.string().url(), status: z.string(),
      evidence: z.object({
        title: z.string().nullable().optional(), description: z.string().nullable().optional(),
        offers: z.array(z.object({ price: z.string().nullable().optional() }).passthrough()).optional(),
        images: z.array(z.string().url()).optional(),
      }).passthrough().optional(),
    }).passthrough()).optional(),
    catalogContext: z.object({ items: z.array(z.object({
      name: z.string(), priceCents: z.number().optional(), oldPriceCents: z.number().optional(), discountPercent: z.number().optional(),
    }).passthrough()).optional() }).passthrough().optional().catch(undefined),
  }).passthrough().parse(briefValue);

  if (brief.language && composition.language !== brief.language) throw new Error('COMPOSITION_LANGUAGE_MISMATCH');
  if (brief.revisionSource) validateCarouselTranslationStructure(composition, brief.revisionSource);
  if ((brief.compositionPolicy?.version ?? 0) >= 4 && !brief.canvasDoc) {
    const firstSlide = composition.slides[0];
    const coverRequest = [brief.request, brief.plan, brief.revisionInstructions].filter(Boolean).join('\n');
    if (firstSlide && !['catalog-image', 'generated-context'].includes(firstSlide.visual.strategy)
      && !brief.picturesMissing?.includes(1)
      && !explicitlyRequestsNonVisualCover(coverRequest) && !explicitlyRequestsNoPictures([brief.request, brief.revisionInstructions].filter(Boolean).join('\n'))) {
      throw new Error('COMPOSITION_COVER_VISUAL_REQUIRED');
    }
  }
  const sources = brief.productEvidence ?? [];
  const evidenceUrls = new Set(sources.filter(source => source.status === 'extracted-unverified').map(source => source.url));
  const images = new Set(sources.filter(source => source.status === 'extracted-unverified').flatMap(source => source.evidence?.images ?? []));
  const hasBrandKit = Boolean(brief.brandSnapshot?.kit);

  for (const item of composition.slides) {
    if (item.visual.strategy === 'catalog-image' && (!evidenceUrls.has(item.visual.sourceUrl) || !images.has(item.visual.imageUrl))) {
      throw new Error('COMPOSITION_IMAGE_NOT_IN_REVIEWED_EVIDENCE');
    }
    if (item.visual.strategy === 'generated-context' && item.visual.referenceProduct
      && (!evidenceUrls.has(item.visual.referenceProduct.sourceUrl) || !images.has(item.visual.referenceProduct.imageUrl))) {
      throw new Error('COMPOSITION_IMAGE_NOT_IN_REVIEWED_EVIDENCE');
    }
    for (const claim of item.claimsToReview) {
      if (claim.provenance.kind === 'product-evidence' && !evidenceUrls.has(claim.provenance.sourceUrl)) throw new Error('COMPOSITION_CLAIM_SOURCE_NOT_IN_REVIEWED_EVIDENCE');
      if (claim.provenance.kind === 'brand-kit' && !hasBrandKit) throw new Error('COMPOSITION_BRAND_KIT_SOURCE_UNAVAILABLE');
    }
  }
  assertNumbersGrounded(composition, caption, brief);
  return flagHighRiskClaims({ ...composition, slides: composition.slides.map(item => ({ ...item, copy: withoutStaleAccent(item.copy) })) }, caption);
}
