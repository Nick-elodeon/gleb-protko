import { describe, expect, it } from 'vitest';
import { SAMPLE_KITS } from '@/lib/content-core/carousel-design/fixtures';
import { designSignals, explainReasons, pinSignature, rankTemplates, rerollSignature, resolveAutoDesign, type AutoBrand } from '@/lib/content-core/carousel-design/auto';
import { enabledTemplates } from '@/lib/content-core/carousel-design/registry';

const euroled: AutoBrand = {
  brandId: 'brand-euroled', name: 'Euroled', colors: SAMPLE_KITS.euroled.colors, website: 'https://euroled.lv', hasLogo: true,
  context: 'Магазин светодиодного освещения: светильники, лампы и LED панели для дома, офиса и магазинов.',
  keywords: ['освещение', 'светильники', 'led'],
};
const madgrow: AutoBrand = {
  brandId: 'brand-madgrow', name: 'Madgrow', colors: SAMPLE_KITS.madgrow.colors, website: 'https://madgrow.lv', hasLogo: true,
  context: 'Платформа автоматизации SMM: аналитика соцсетей, маркетинг и контент-планы для компаний.',
  keywords: ['smm', 'маркетинг', 'соцсети'],
};
const empty = (brandId: string): AutoBrand => ({ brandId, name: 'Brand', colors: [] });

describe('Auto design', () => {
  it('is deterministic', () => {
    expect(rankTemplates(euroled)).toEqual(rankTemplates(euroled));
    expect(resolveAutoDesign(madgrow, {}, undefined, new Date(0))).toEqual(resolveAutoDesign(madgrow, {}, undefined, new Date(0)));
  });

  it('gives a lighting retail brand and a social-media SaaS brand different templates', () => {
    const shop = resolveAutoDesign(euroled).design.template, saas = resolveAutoDesign(madgrow).design.template;
    expect(shop).toBe('split-panel');
    expect(saas).toBe('aurora');
    expect(shop).not.toBe(saas);
  });

  it('reads the signals the plan describes', () => {
    expect(designSignals(euroled)).toMatchObject({ shop: 1, dark: 1 });
    expect(designSignals(madgrow)).toMatchObject({ tech: 1, dark: 1, highSat: 1 });
    expect(designSignals(madgrow).shop).toBeUndefined();
  });

  it('does not mistake short stems for words inside other words', () => {
    expect(designSignals({ ...empty('x'), name: 'Retail Group', context: 'retail of paint' }).tech).toBeUndefined();
    expect(designSignals({ ...empty('x'), name: 'Madgrow', context: 'автоматизация' }).luxury).toBeUndefined();
  });

  it('the education preset moves a SaaS brand to steps, the sale preset keeps retail on split-panel', () => {
    expect(resolveAutoDesign(madgrow, { preset: 'education' }).design.template).toBe('steps');
    expect(resolveAutoDesign(euroled, { preset: 'sale' }).design.template).toBe('split-panel');
  });

  it('brands with no signals are spread over the templates by their id', () => {
    const winners = new Set<string>();
    for (let i = 0; i < 200; i++) winners.add(resolveAutoDesign(empty(`brand-${i}-${(i * 7919).toString(36)}`)).design.template);
    expect(winners.size).toBe(enabledTemplates().length);
  });

  it('a saved signature is reused and never recomputed', () => {
    const first = resolveAutoDesign(euroled, {}, undefined, new Date('2026-12-01T00:00:00Z'));
    expect(first.reused).toBe(false);
    const again = resolveAutoDesign(madgrow, { preset: 'education' }, first.signature);
    expect(again.reused).toBe(true);
    expect(again.design.template).toBe(first.signature.template);
  });

  it('only the candidates given compete', () => {
    const ranked = rankTemplates(euroled, {}, ['classic', 'steps']).map(item => item.template);
    expect(new Set(ranked)).toEqual(new Set(['classic', 'steps']));
    expect(new Set(rankTemplates(euroled).map(item => item.template))).toEqual(new Set(enabledTemplates().map(item => item.id)));
  });

  const brandOf = (name: string, context: string, colors: string[] = ['#1E2022', '#8A6F3A']): AutoBrand => ({ brandId: `brand-${name}`, name, context, colors });
  const winner = (brand: AutoBrand, options = {}) => resolveAutoDesign(brand, options).design.template;

  it('premium, beauty and jewelry brands get the noir look', () => {
    expect(winner(brandOf('Aurum', 'Ювелирные украшения премиум: золото и бриллианты'))).toBe('dark-premium');
    expect(winner(brandOf('Lūcija', 'Skaistumkopšanas klīnika un spa: kosmetoloģija, masāža', ['#F6EFEA', '#9C6B5E']))).toBe('dark-premium');
    expect(winner(brandOf('Noir', 'Luxury perfume boutique', ['#111111', '#C9A24B']))).toBe('dark-premium');
  });

  it('fashion, food and kids brands get pop', () => {
    expect(winner(brandOf('Fresh', 'Свежие соки и смузи: напитки для кафе', ['#FFF3E0', '#FF6B00', '#FFB800']))).toBe('pop');
    expect(winner(brandOf('Mazie', 'Bērnu apģērbi un rotaļlietas, bērnu svētki un dāvanas', ['#FFFAE5', '#E5383B']))).toBe('pop');
    expect(winner(brandOf('Moda', 'Fashion и модная одежда: стиль и новые коллекции', ['#FFFFFF', '#FF2E88']))).toBe('pop');
  });

  it('photo, interior and real-estate brands get the photo frame', () => {
    expect(winner(brandOf('Kadrs', 'Фотостудия и интерьерная фотосъёмка, фотограф', ['#F4EFE6', '#C2452D']))).toBe('gallery-frame');
    expect(winner(brandOf('Nams', 'Nekustamais īpašums: dzīvokļi un mājas Rīgā', ['#F4EFE6', '#2F5D50']))).toBe('gallery-frame');
    expect(winner(brandOf('Estate', 'Real estate agency: apartments and property photo tours', ['#F4EFE6', '#2F5D50']))).toBe('gallery-frame');
  });

  it('media, blog and consulting brands get the magazine', () => {
    expect(winner(brandOf('Daily', 'Медиа и блог о бизнесе, подкаст и рассылка', ['#F4EFE6', '#C2452D']))).toBe('editorial');
    expect(winner(brandOf('Konsults', 'Konsultāciju aģentūra un žurnāls uzņēmējiem', ['#FFFFFF', '#222222']))).toBe('editorial');
    expect(winner(brandOf('Advisory', 'Business consulting agency and newsletter', ['#FFFFFF', '#222222']))).toBe('editorial');
  });

  it('architecture and minimal brands get the quiet look', () => {
    expect(winner(brandOf('Linea', 'Архитектурное бюро: минимализм, бетон, скандинавский стиль', ['#F2F2F0', '#555555']))).toBe('minimal');
    expect(winner(brandOf('Forma', 'Arhitektūras birojs, minimālisms', ['#FFFFFF', '#444444']))).toBe('minimal');
    expect(winner(brandOf('Plan', 'Architecture studio, minimal houses', ['#FFFFFF', '#444444']))).toBe('minimal');
  });

  it('the new signals are read and explained', () => {
    expect(designSignals(brandOf('Daily', 'blog and media'))).toMatchObject({ media: expect.any(Number) });
    expect(explainReasons(['arch'], 'en')).toContain('Architecture');
    expect(explainReasons(['fashion', 'estate'], 'ru')).toContain('Мода');
  });

  it('re-roll walks the ranked list and wraps', () => {
    let signature = resolveAutoDesign(euroled).signature;
    const seen = [signature.template];
    for (let i = 0; i < signature.ranked.length; i++) { signature = rerollSignature(euroled, {}, signature); seen.push(signature.template); }
    expect(seen[1]).toBe(resolveAutoDesign(euroled).signature.ranked[1]);
    expect(new Set(seen.slice(0, -1)).size).toBe(signature.ranked.length);
    expect(seen.at(-1)).toBe(seen[0]);
  });

  it('pinning keeps the rest of the ranking and accepts a template the ranking did not list', () => {
    const base = resolveAutoDesign(euroled).signature;
    expect(pinSignature(euroled, {}, base, 'steps').template).toBe('steps');
    expect(pinSignature(euroled, {}, base, 'steps').ranked).toEqual(base.ranked);
    expect(pinSignature(euroled, {}, undefined, 'steps').ranked).toContain('steps');
  });

  it('explains the two largest reasons in every language', () => {
    const { reasons } = resolveAutoDesign(euroled);
    expect(explainReasons(reasons, 'ru')).toMatch(/^Магазин/u);
    expect(explainReasons(reasons, 'en').toLowerCase()).toContain('retail');
    expect(explainReasons([], 'lv')).toBe('');
  });
});
