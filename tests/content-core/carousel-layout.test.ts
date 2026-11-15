import { describe, expect, it } from 'vitest';
import { applyStyleToAllSlides, buildDefaultSlideLayout, elementBox, fitCtaButton, hasProductCard, layoutToSvg, SLIDE_PICTURE, moveLayoutElement, slideLayout, updateLayoutElement, withPhotoBackground } from '@/lib/content-core/carousel-layout';

const input = { headline: 'Make summer evenings feel softer', body: 'Thoughtful light can transform the garden.', role: 'hook', strategy: 'typographic' as const, brandName: 'Euro & LED', colors: ['#399A3C', '#FAB712'], index: 0, total: 5, hasBackgroundImage: false };

describe('carousel slide layout', () => {
  it('builds a valid house layout with brand accent and escaped text', () => {
    const layout = buildDefaultSlideLayout(input);
    expect(slideLayout.parse(layout)).toEqual(layout);
    const svg = layoutToSvg(layout);
    expect(svg).toContain('fill="#399A3C"');
    expect(svg).toContain('EURO &amp; LED');
    expect(svg.startsWith('<svg')).toBe(true);
  });

  it('skips decorative base elements when a photo is the background', () => {
    const layout = buildDefaultSlideLayout({ ...input, strategy: 'generated-context', hasBackgroundImage: true });
    expect(layout.elements.some(element => element.id === 'base')).toBe(false);
    expect(layout.elements.some(element => element.kind === 'shade')).toBe(true);
  });

  it('moves, recolours and hides elements without touching others', () => {
    const layout = buildDefaultSlideLayout(input);
    const edited = updateLayoutElement(updateLayoutElement(layout, 'headline', { x: 120, y: 700, fill: '#FAB712', fontSize: 64 }), 'counter', { hidden: true });
    const headline = edited.elements.find(element => element.id === 'headline');
    expect(headline).toMatchObject({ kind: 'text', x: 120, y: 700, fill: '#FAB712', fontSize: 64 });
    expect(layoutToSvg(edited)).not.toContain('width="916" height="4" rx="2" fill="#399A3C"');
    expect(edited.elements.find(element => element.id === 'body')).toEqual(layout.elements.find(element => element.id === 'body'));
  });

  it('rejects unknown elements, forged ids and invalid values', () => {
    const layout = buildDefaultSlideLayout(input);
    expect(() => updateLayoutElement(layout, 'missing', { x: 1 })).toThrow('CAROUSEL_LAYOUT_ELEMENT_NOT_FOUND');
    expect(() => updateLayoutElement(layout, 'headline', { fill: 'red' })).toThrow();
    expect(() => updateLayoutElement(layout, 'headline', { fontFamily: 'x"><script>' })).toThrow();
    expect(slideLayout.safeParse({ ...layout, elements: [...layout.elements, layout.elements[0]] }).success).toBe(false);
    expect(slideLayout.safeParse({ ...layout, background: { zoom: 9, focusX: 0.5, focusY: 0.5 } }).success).toBe(false);
  });

  it('refuses text that no longer fits instead of clipping it', () => {
    const layout = buildDefaultSlideLayout(input);
    const edited = updateLayoutElement(layout, 'headline', { text: 'word '.repeat(120) });
    expect(() => layoutToSvg(edited)).toThrow('CAROUSEL_RENDER_COPY_OVERFLOW');
  });

  it('measures element boxes and moves elements without leaving reach', () => {
    const layout = buildDefaultSlideLayout(input);
    const headline = layout.elements.find(element => element.id === 'headline')!;
    const box = elementBox(headline);
    expect(box.width).toBe(916);
    expect(box.height).toBeGreaterThan(70);
    const moved = moveLayoutElement(layout, 'headline', 10, -20);
    expect(moved.elements.find(element => element.id === 'headline')).toMatchObject({ x: 92, y: (headline as { y: number }).y - 20 });
    const far = moveLayoutElement(layout, 'orb-1', 99999, -99999);
    expect(far.elements.find(element => element.id === 'orb-1')).toMatchObject({ cx: 1280, cy: -200 });
    expect(moveLayoutElement(layout, 'shade', 5, 5)).toBe(layout);
  });

  it('copies styling, not text or position, to the same element on other slides', () => {
    const a = buildDefaultSlideLayout(input);
    const b = buildDefaultSlideLayout({ ...input, headline: 'Another headline', index: 1 });
    const styled = updateLayoutElement(updateLayoutElement(a, 'headline', { fill: '#FAB712', fontSize: 60, x: 150, text: 'Changed' }), 'counter', { hidden: true });
    const [, copied] = applyStyleToAllSlides([styled, b], styled, 'headline');
    expect(copied.elements.find(element => element.id === 'headline')).toMatchObject({ fill: '#FAB712', fontSize: 60, text: 'ANOTHER HEADLINE', x: 82 });
    const [, hiddenCopy] = applyStyleToAllSlides([styled, b], styled, 'counter');
    expect(hiddenCopy.elements.find(element => element.id === 'counter')?.hidden).toBe(true);
    expect(applyStyleToAllSlides([b], styled, 'missing')).toEqual([b]);
  });
});

describe('outlined text', () => {
  const fake: import('@/lib/content-core/carousel-layout').GlyphFont = {
    measure: (text, size, spacing) => text.length * size * 0.5 + spacing * Math.max(0, text.length - 1),
    path: (text, x, y, size) => `M${x} ${y}h${text.length * size * 0.5}`,
  };
  const layout = buildDefaultSlideLayout({ headline: 'Warm light at home', body: 'Calm evening.', role: 'hook', strategy: 'typographic', brandName: 'Brand', colors: ['#399A3C'], index: 0, total: 1, hasBackgroundImage: false });

  it('uses paths instead of text when a font resolves and keeps <text> otherwise', () => {
    const withFont = layoutToSvg(updateLayoutElement(layout, 'headline', { fontFamily: 'Inter, sans-serif' }), family => family?.startsWith('Inter') ? fake : undefined);
    expect(withFont).toContain('<path d="M');
    expect(withFont.match(/<text /g)?.length).toBeGreaterThan(0); // other elements still use the default font
    expect(layoutToSvg(layout)).not.toContain('<path d="M');
  });

  it('wraps by measured width and reports overflow', () => {
    const narrow = updateLayoutElement(layout, 'headline', { fontFamily: 'Inter', wrapWidth: 200, maxLines: 1, fontSize: 40 });
    expect(() => layoutToSvg(narrow, () => fake)).toThrow('CAROUSEL_RENDER_COPY_OVERFLOW');
    const wide = updateLayoutElement(layout, 'headline', { fontFamily: 'Inter', wrapWidth: 900, maxLines: 1, fontSize: 40 });
    expect(() => layoutToSvg(wide, () => fake)).not.toThrow();
  });
});

describe('photo background', () => {
  it('hides the generated backdrop, keeps shading and resets the crop', () => {
    const typographic = buildDefaultSlideLayout({ ...input, strategy: 'typographic' });
    const cropped = { ...typographic, background: { zoom: 2, focusX: 0.1, focusY: 0.9 } };
    const photo = withPhotoBackground(cropped);
    const hidden = photo.elements.filter(element => element.hidden).map(element => element.id).sort();
    expect(hidden).toEqual(['base', 'orb-1', 'orb-2']);
    expect(photo.elements.find(element => element.id === 'shade')?.hidden).toBeUndefined();
    expect(photo.background).toEqual({ zoom: 1, focusX: 0.5, focusY: 0.5 });
    expect(photo.elements.find(element => element.id === 'headline')).toEqual(typographic.elements.find(element => element.id === 'headline'));
  });
});

describe('copy fitting and brand typography', () => {
  const measureFont = (family: string | undefined): import('@/lib/content-core/carousel-layout').GlyphFont | undefined => family?.startsWith('Inter') ? {
    measure: (text, size) => Array.from(text).length * size * 0.5, path: () => 'M0 0',
  } : undefined;
  const base = { ...input, strategy: 'typographic' as const };

  it('keeps the standard sizes when the copy fits', () => {
    const layout = buildDefaultSlideLayout({ ...base, headline: 'Warm light at home' });
    expect(layout.elements.find(element => element.id === 'headline')).toMatchObject({ fontSize: 88, lineHeight: 94 });
  });

  it('shrinks long copy to fit instead of failing, and still refuses copy that cannot fit', () => {
    const long = 'Soft evening light makes every terrace feel calm and welcoming';
    const fitted = buildDefaultSlideLayout({ ...base, headline: long });
    const headline = fitted.elements.find(element => element.id === 'headline');
    expect(headline?.kind === 'text' && headline.fontSize).toBeLessThan(88);
    expect(() => layoutToSvg(fitted)).not.toThrow();
    expect(() => buildDefaultSlideLayout({ ...base, headline: 'word '.repeat(120) })).toThrow('CAROUSEL_RENDER_COPY_OVERFLOW');
  });

  it('applies bundled brand fonts to headline and body only', () => {
    const layout = buildDefaultSlideLayout({ ...base, headingFont: 'Inter', bodyFont: 'Inter', fonts: measureFont });
    expect(layout.elements.find(element => element.id === 'headline')).toMatchObject({ fontFamily: 'Inter, sans-serif', weight: 700 });
    expect(layout.elements.find(element => element.id === 'body')).toMatchObject({ fontFamily: 'Inter, sans-serif', weight: 400 });
    expect(layout.elements.find(element => element.id === 'counter')).toMatchObject({ fontFamily: 'Arial,sans-serif' });
    const unknown = buildDefaultSlideLayout({ ...base, headingFont: 'DM Sans', fonts: measureFont });
    expect(unknown.elements.find(element => element.id === 'headline')).not.toHaveProperty('fontFamily');
  });
});

describe('default layout', () => {
  it('does not print the internal slide role on the slide', () => {
    const layout = buildDefaultSlideLayout({ headline: 'A', body: 'B', role: 'hook', strategy: 'typographic', brandName: 'X', colors: [], index: 0, total: 2, hasBackgroundImage: false });
    expect(layout.elements.some(element => element.id === 'role')).toBe(false);
  });
});

describe('brand logo element', () => {
  const input: Parameters<typeof buildDefaultSlideLayout>[0] = { headline: 'A', body: 'B', role: 'hook', strategy: 'typographic', brandName: 'Euroled', colors: [], index: 0, total: 2, hasBackgroundImage: false };
  it('replaces the written brand name when a logo asset is known', () => {
    const layout = buildDefaultSlideLayout({ ...input, logoAssetId: 'cmlogo12345' });
    expect(layout.elements.find(element => element.id === 'logo')).toMatchObject({ kind: 'logo', assetId: 'cmlogo12345' });
    expect(layout.elements.find(element => element.id === 'brand-footer')).toMatchObject({ hidden: true });
  });
  it('has no logo element without a logo', () => {
    expect(buildDefaultSlideLayout(input).elements.some(element => element.kind === 'logo')).toBe(false);
  });
  it('draws the logo only when the image resolves and skips it otherwise', () => {
    const layout = buildDefaultSlideLayout({ ...input, logoAssetId: 'cmlogo12345' });
    expect(layoutToSvg(layout)).not.toContain('<image');
    const svg = layoutToSvg(layout, undefined, id => id === 'cmlogo12345' ? { href: 'data:image/png;base64,AAAA' } : undefined);
    expect(svg).toContain('<image href="data:image/png;base64,AAAA"');
    expect(svg).toContain('preserveAspectRatio="xMaxYMid meet"');
  });
  it('rejects an unsafe asset id', () => {
    expect(() => slideLayout.parse({ version: 1, background: { zoom: 1, focusX: .5, focusY: .5 }, elements: [{ id: 'logo', kind: 'logo', assetId: '"><script>', x: 0, y: 0, width: 100, height: 40 }] })).toThrow();
  });
});

describe('house style v2', () => {
  const base: Parameters<typeof buildDefaultSlideLayout>[0] = { headline: 'Gaismas virtenes visai vasarai', body: 'Teksts.', role: 'hook', strategy: 'generated-context', brandName: 'Euroled', colors: ['#399A3C'], index: 1, total: 4, hasBackgroundImage: true, kicker: 'Izturīgas ārtelpu gaismas', accentWords: ['vasarai'] };
  it('sets the headline in capitals, with the accent words in the brand colour', () => {
    const layout = buildDefaultSlideLayout(base);
    expect(layout.elements.find(element => element.id === 'headline')).toMatchObject({ text: 'GAISMAS VIRTENES VISAI VASARAI', accentWords: ['vasarai'], accentFill: '#399A3C' });
    expect(layout.elements.find(element => element.id === 'brand-name')).toMatchObject({ text: 'IZTURĪGAS ĀRTELPU GAISMAS' });
    expect(buildDefaultSlideLayout({ ...base, caps: false }).elements.find(element => element.id === 'headline')).toMatchObject({ text: 'Gaismas virtenes visai vasarai' });
  });
  it('anchors the text block to the bottom over a picture and keeps it above the footer', () => {
    const layout = buildDefaultSlideLayout(base);
    const body = layout.elements.find(element => element.id === 'body')!;
    expect(body.kind === 'text' && body.y).toBeLessThanOrEqual(1130);
    expect(layout.elements.some(element => element.id === 'progress-fill')).toBe(false);
  });
  it('draws accent words in another colour and keeps the other words in the text colour', async () => {
    const layout = buildDefaultSlideLayout(base);
    // GP: SA's bundled server font resolver is not ported (GP renders with Satori); the default <text> path is checked.
    const svg = layoutToSvg(layout);
    expect(svg).toContain('fill="#399A3C"');
    expect(svg.match(/fill="#FFFFFF"/g)!.length).toBeGreaterThanOrEqual(3);
  });
  it('adds a CTA button under the copy that stays above the footer, with readable text on light accents', () => {
    const layout = buildDefaultSlideLayout({ ...base, cta: 'Uz veikalu' });
    const button = layout.elements.find(element => element.id === 'cta-button')!;
    const label = layout.elements.find(element => element.id === 'cta-label')!;
    const body = layout.elements.find(element => element.id === 'body')!;
    expect(button.kind === 'rect' && body.kind === 'text' && button.y > body.y).toBe(true);
    expect(button.kind === 'rect' && button.y + button.height).toBeLessThanOrEqual(1180);
    // White on the brand green is only 3.6:1, so the label falls back to the readable dark colour (AA 4.5:1).
    expect(label).toMatchObject({ text: 'UZ VEIKALU', fill: '#111111', anchor: 'middle' });
    const yellow = buildDefaultSlideLayout({ ...base, colors: ['#FAB712'], cta: 'Uz veikalu' });
    expect(yellow.elements.find(element => element.id === 'cta-label')).toMatchObject({ fill: '#111111' });
    expect(buildDefaultSlideLayout(base).elements.some(element => element.id === 'cta-button')).toBe(false);
  });
  it('shows a catalog picture as a product card with name and price, and no full-slide shading', () => {
    const layout = buildDefaultSlideLayout({ ...base, strategy: 'catalog-image', product: { title: 'LED gaismas virtene BALL 10 m ar ļoti garu nosaukumu, kas neietilpst vienā rindā', price: '24,99 €' } });
    const card = layout.elements.find(element => element.id === 'product-card')!;
    expect(card).toMatchObject({ kind: 'product', fill: '#FFFFFF', infoHeight: 104 });
    expect(layout.elements.some(element => element.id === 'shade')).toBe(false);
    const title = layout.elements.find(element => element.id === 'product-title')!;
    expect(title.kind === 'text' && title.text.endsWith('…')).toBe(true);
    expect(layout.elements.find(element => element.id === 'product-price')).toMatchObject({ text: '24,99 €', fill: '#399A3C' });
    const svg = layoutToSvg(layout, undefined, key => key === SLIDE_PICTURE ? { href: 'data:image/png;base64,AA' } : undefined);
    expect(svg).toContain('preserveAspectRatio="xMidYMid meet"');
    expect(hasProductCard(layout)).toBe(true);
    expect(hasProductCard(buildDefaultSlideLayout({ ...base, strategy: 'catalog-image', hasBackgroundImage: false }))).toBe(false);
  });
  it('shows the site and shop address instead of the number on the closing slide only', () => {
    const last = buildDefaultSlideLayout({ ...base, index: 3, total: 4, address: 'Lubānas iela 78, Rīga', site: 'euroled.lv' });
    expect(last.elements.find(element => element.id === 'brand-address')).toMatchObject({ text: 'EUROLED.LV  ·  Lubānas iela 78, Rīga' });
    expect(last.elements.find(element => element.id === 'counter')).toMatchObject({ hidden: true });
    const middle = buildDefaultSlideLayout({ ...base, index: 1, total: 4, address: 'Lubānas iela 78, Rīga' });
    expect(middle.elements.some(element => element.id === 'brand-address')).toBe(false);
  });
});

describe('fitCtaButton', () => {
  const withCta = () => buildDefaultSlideLayout({ ...input, cta: 'Uz veikalu' });
  it('widens the plate and keeps the label centred when the label text grows', () => {
    const before = withCta();
    const edited = updateLayoutElement(before, 'cta-label', { text: 'SKATĪT KOLEKCIJU MĀJASLAPĀ →' });
    const fitted = fitCtaButton(edited);
    const plate = fitted.elements.find(element => element.id === 'cta-button');
    const label = fitted.elements.find(element => element.id === 'cta-label');
    const old = before.elements.find(element => element.id === 'cta-button');
    expect(plate?.kind === 'rect' && old?.kind === 'rect' && plate.width > old.width).toBe(true);
    expect(plate?.kind === 'rect' && label?.kind === 'text' && label.x === plate.x + Math.round(plate.width / 2)).toBe(true);
    expect(slideLayout.parse(fitted)).toEqual(fitted);
  });
  it('leaves layouts without a button untouched', () => {
    const plain = buildDefaultSlideLayout(input);
    expect(fitCtaButton(plain)).toBe(plain);
  });
  it('puts a price tag with the product name and price over a picture slide, clear of the copy', () => {
    const layout = buildDefaultSlideLayout({ ...input, strategy: 'generated-context', hasBackgroundImage: true, product: { title: 'LED virtene 10 m', price: '27,25 €' } });
    expect(slideLayout.parse(layout)).toEqual(layout);
    const tag = layout.elements.find(element => element.id === 'price-tag');
    const kicker = layout.elements.find(element => element.id === 'brand-name');
    expect(tag).toMatchObject({ kind: 'rect', x: 84, width: 912, height: 112 });
    expect(layout.elements.find(element => element.id === 'price-tag-price')).toMatchObject({ text: '27,25 €' });
    expect(layout.elements.find(element => element.id === 'price-tag-title')).toMatchObject({ text: 'LED virtene 10 m' });
    expect((tag as { y: number }).y + 112).toBeLessThan((kicker as { y: number }).y);
    expect(buildDefaultSlideLayout({ ...input, strategy: 'generated-context', hasBackgroundImage: true }).elements.some(element => element.id === 'price-tag')).toBe(false);
  });
});
