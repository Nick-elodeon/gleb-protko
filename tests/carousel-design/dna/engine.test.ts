import { describe, expect, it } from 'vitest';
import { metricsFontResolver as bundledFontResolver } from '@/lib/content-core/font-metrics';
import { canvasOf, CANVAS_FORMATS, slideLayout, type CanvasFormat, type DefaultLayoutInput } from '@/lib/content-core/carousel-layout';
import { contrastIssues } from '@/lib/content-core/carousel-design/contrast';
import { SAMPLE_KITS } from '@/lib/content-core/carousel-design/fixtures';
import { buildUniqueSlide } from '@/lib/content-core/carousel-design/dna/engine';
import { generateDna, SHIPPED_ARCHETYPES } from '@/lib/content-core/carousel-design/dna/generate';
import { makeDna } from '@/lib/content-core/carousel-design/dna/presets';

type Copy = { id: string; headline: string; body: string; kicker: string; accent: string; cta: string };
const COPIES: Copy[] = [
  { id: 'typical', headline: 'Свет, который продаёт', body: 'Правильное освещение витрины и зала заметно увеличивает продажи уже в первый месяц.', kicker: 'Освещение', accent: 'продаёт', cta: 'Написать нам' },
  { id: 'long-headline', headline: 'Превратите витрину в место, куда хочется зайти и вернуться снова', body: 'Свет, цвет и порядок на полках работают вместе: покупатель задерживается дольше, берёт больше и возвращается снова.', kicker: 'Витрина и свет для магазина', accent: 'хочется', cta: 'Получить бесплатную консультацию' },
  { id: 'long-body', headline: 'Три простых шага', body: 'Сначала смотрим на магазин глазами покупателя и находим, где он проходит мимо. Затем подбираем свет под каждую зону и считаем окупаемость. Монтаж за один день, гарантия три года.', kicker: 'Как мы работаем', accent: 'простых', cta: 'Начать' },
  { id: 'lv-words', headline: 'Apgaismojumsistēmu uzstādīšana veikaliem', body: 'Elektroiekārtu pārkvalifikācijas pakalpojumi uzņēmumiem un iedzīvotājiem visā Latvijā, bezmaksas konsultācijas.', kicker: 'Apgaismojums veikaliem', accent: 'uzstādīšana', cta: 'Saņemt bezmaksas konsultāciju' },
  { id: 'ru-words', headline: 'Нанотехнологические решения для вашего бизнеса', body: 'Электрооборудование высокотехнологичных производственных предприятий и жизнеобеспечивающие системы.', kicker: 'Высокотехнологичные решения', accent: 'решения', cta: 'Получить консультацию' },
  { id: 'empty-body', headline: 'Три простых шага', body: '', kicker: 'Старт', accent: 'простых', cta: 'Начать' },
];
const KINDS = ['S', 'P', 'C'] as const;
const KITS = ['madgrow', 'euroled', 'light-cream'] as const;
const TOTAL = 5;

function inputFor(kit: (typeof KITS)[number], copy: Copy, kind: (typeof KINDS)[number], index: number, logo: boolean): DefaultLayoutInput {
  const k = SAMPLE_KITS[kit], closing = index === TOTAL - 1;
  return {
    headline: copy.headline, body: copy.body, role: index === 0 ? 'hook' : closing ? 'cta' : 'point',
    strategy: kind === 'S' ? 'typographic' : kind === 'P' ? 'generated-context' : 'catalog-image',
    brandName: k.name, colors: k.colors, index, total: TOTAL, hasBackgroundImage: kind !== 'S', fonts: bundledFontResolver,
    kicker: copy.kicker, accentWords: [copy.accent], ...(index === 0 || closing ? { cta: copy.cta } : {}),
    ...(kind === 'C' ? { product: { title: 'Подвесной светодиодный светильник для торгового зала, 120 Вт', price: '1 249,90 €' } } : {}),
    address: k.address, site: k.site.replace(/^https?:\/\//u, ''), ...(logo ? { logoAssetId: 'logo0123456789' } : {}),
  };
}

describe('the engine on stress copy', () => {
  for (const archetype of SHIPPED_ARCHETYPES) {
    it(`${archetype}: every slide role, kind and copy has 0 layout-QA errors, 0 contrast issues and no failed slide`, () => {
      const problems: string[] = [];
      let slides = 0, safe = 0;
      for (const kit of KITS) for (let reroll = 0; reroll < 2; reroll++) {
        const k = SAMPLE_KITS[kit];
        const dna = generateDna({ brandId: `${kit}-${archetype}`, name: k.name, colors: k.colors }, { archetypes: [archetype], reroll });
        for (const copy of COPIES) for (const kind of KINDS) for (let index = 0; index < TOTAL; index++) {
          const logo = (index + reroll) % 2 === 0;
          const input = inputFor(kit, copy, kind, index, logo);
          slides++;
          try {
            const built = buildUniqueSlide(dna, input);
            if (built.mode === 'safe') safe++;
            const errors = built.report.issues.filter(issue => issue.severity === 'error');
            const contrast = contrastIssues(built.layout, bundledFontResolver);
            if (built.mode === 'failed' || errors.length || contrast.length) problems.push(`${kit}/r${reroll}/${copy.id}/${kind}/${index} ${built.mode} ${errors.slice(0, 2).map(e => `${e.code}:${e.id}`).join(',')}${contrast.length ? ` contrast:${contrast[0].id}` : ''}`);
            expect(built.layout.elements.every(element => Boolean(element.qa) || /^(deco|tex|grade|scrim|base|bg|logo|product|counter|brand|cta|headline|body|card|panorama)/u.test(element.id))).toBe(true);
            expect(built.layout.elements.length).toBeLessThanOrEqual(90);
          } catch (error) { problems.push(`${kit}/r${reroll}/${copy.id}/${kind}/${index} THROW ${(error as Error).message.slice(0, 80)}`); }
        }
      }
      expect(problems.slice(0, 8)).toEqual([]);
      // The archetype's own variant carries the slide: the safe plate is a rare fallback, not a way of working.
      expect(safe / slides).toBeLessThan(0.04);
    }, 60_000);
  }

  it('is deterministic and fast', () => {
    const dna = generateDna({ brandId: 'perf', name: 'Perf', colors: ['#7C5CFF', '#2DD4BF'] });
    const input = inputFor('madgrow', COPIES[0], 'P', 0, true);
    const a = buildUniqueSlide(dna, input), b = buildUniqueSlide(dna, input);
    expect(JSON.stringify(a.layout)).toBe(JSON.stringify(b.layout));
    const start = performance.now();
    for (let i = 0; i < 40; i++) buildUniqueSlide(dna, inputFor('madgrow', COPIES[i % COPIES.length], KINDS[i % 3], i % TOTAL, false));
    expect((performance.now() - start) / 40).toBeLessThan(60);
  });

  it('emits ordinary layout JSON that the stored-layout schema accepts, with a qa role on every container, obstacle and copy element', () => {
    const dna = generateDna({ brandId: 'schema', name: 'Schema', colors: ['#399A3C', '#FAB712'] });
    for (const kind of KINDS) for (let index = 0; index < TOTAL; index++) {
      const { layout } = buildUniqueSlide(dna, inputFor('euroled', COPIES[0], kind, index, true));
      expect(() => slideLayout.parse(JSON.parse(JSON.stringify(layout)))).not.toThrow();
      const copy = layout.elements.filter(element => element.kind === 'text' && ['headline', 'body', 'cta-label'].includes(element.id));
      expect(copy.every(element => 'qa' in element && element.qa)).toBe(true);
    }
  });

  it('keeps the classic default untouched when no DNA is used (the preset DNA builds as well)', () => {
    const { mode } = buildUniqueSlide(makeDna(), inputFor('madgrow', COPIES[0], 'S', 1, false));
    expect(mode).not.toBe('failed');
    expect(CANVAS_FORMATS['4:5'].height).toBe(1350);
  });
});

const OTHER_FORMATS: Array<Exclude<CanvasFormat, '4:5'>> = ['1:1', '9:16'];
const formatStats: Record<string, { slides: number; safe: number }> = {};

describe.each(OTHER_FORMATS)('the engine in the %s canvas', format => {
  for (const archetype of SHIPPED_ARCHETYPES) {
    it(`${archetype}: right canvas size, 0 layout-QA errors, 0 contrast issues, no failed slide`, () => {
      const problems: string[] = [];
      const stats = formatStats[format] ??= { slides: 0, safe: 0 };
      for (const kit of ['madgrow', 'euroled'] as const) {
        const k = SAMPLE_KITS[kit];
        const dna = generateDna({ brandId: `${kit}-${archetype}`, name: k.name, colors: k.colors }, { archetypes: [archetype], reroll: 0 });
        for (const copy of COPIES) for (const kind of KINDS) for (const index of [0, 1, TOTAL - 1]) {
          const input = { ...inputFor(kit, copy, kind, index, index % 2 === 0), format };
          stats.slides++;
          try {
            const built = buildUniqueSlide(dna, input);
            if (built.mode === 'safe') stats.safe++;
            const size = canvasOf(built.layout);
            const errors = built.report.issues.filter(issue => issue.severity === 'error');
            const contrast = contrastIssues(built.layout, bundledFontResolver);
            if (size.width !== CANVAS_FORMATS[format].width || size.height !== CANVAS_FORMATS[format].height || built.mode === 'failed' || errors.length || contrast.length) problems.push(`${kit}/${copy.id}/${kind}/${index} ${built.mode} ${size.height} ${errors.slice(0, 2).map(e => `${e.code}:${e.id}`).join(',')}`);
          } catch (error) { problems.push(`${kit}/${copy.id}/${kind}/${index} THROW ${(error as Error).message.slice(0, 80)}`); }
        }
      }
      expect(problems.slice(0, 8)).toEqual([]);
    }, 60_000);
  }

  it('uses the archetype variants, not the safe plate, for almost every slide', () => {
    const stats = formatStats[format];
    expect(stats.slides).toBeGreaterThan(0);
    const rate = stats.safe / stats.slides;
    console.log(`engine ${format}: ${stats.slides} slides, ${stats.safe} on the safe variant (${(rate * 100).toFixed(1)}%)`);
    expect(rate).toBeLessThan(0.08);
  });

  it('keeps 4:5 output free of a canvas field and the other formats explicit', () => {
    const dna = generateDna({ brandId: 'canvas', name: 'Canvas', colors: ['#399A3C', '#FAB712'] });
    const base = inputFor('euroled', COPIES[0], 'S', 1, false);
    expect(buildUniqueSlide(dna, base).layout.canvas).toBeUndefined();
    expect(buildUniqueSlide(dna, { ...base, format }).layout.canvas).toEqual(CANVAS_FORMATS[format]);
  });
});
