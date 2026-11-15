import { z } from 'zod';

/**
 * Carousel purpose presets (P2.6-6). A preset is context for the composer, not a template:
 * it suggests the slide arc, tone, text density, how products are shown and what kind of
 * closing step fits. The user's request and the brand kit always take priority.
 */
export const STYLE_PRESET_IDS = ['auto', 'sale', 'brand', 'education', 'inspiration', 'comparison', 'news'] as const;
export const stylePresetId = z.enum(STYLE_PRESET_IDS);
export type StylePresetId = z.infer<typeof stylePresetId>;

/** Inclusive slide-count range a preset asks for; the schema limit (20) always applies on top. */
export type SlideRange = { min: number; max: number };
type Preset = {
  label: { ru: string; lv: string; en: string }; hint: { ru: string; lv: string; en: string }; guidance: string;
  /** Slide count this purpose usually needs; absent means the default 3-4. */
  slides?: SlideRange;
  /** Surface hint for slides without a photo; a clearly light or dark brand colour still wins. */
  theme?: 'light' | 'dark';
};

export const STYLE_PRESETS: Record<StylePresetId, Preset> = {
  auto: {
    label: { ru: 'Авто — по запросу', lv: 'Automātiski — pēc pieprasījuma', en: 'Auto — from the request' },
    hint: { ru: 'Нейросеть сама поймёт цель из текста.', lv: 'MI pats sapratīs mērķi no teksta.', en: 'The AI infers the goal from your text.' },
    guidance: 'No preset: infer the purpose from the request.',
  },
  sale: {
    label: { ru: 'Продажа товара', lv: 'Preces pārdošana', en: 'Product sale' },
    hint: { ru: 'Крючок, польза, карточки товаров с ценой, кнопка «в магазин».', lv: 'Āķis, ieguvums, preču kartītes ar cenu, poga uz veikalu.', en: 'Hook, benefit, product cards with price, a store button.' },
    guidance: 'Purpose: sell specific linked products. Arc: hook built on the customer outcome → why it matters → one product-detail slide per key linked product (catalog-image product card, benefit headline, short body with one or two concrete reviewed facts) → closing slide with a clear cta to buy or visit the store. Text density: low. Prefer catalog-image for products; generated-context lifestyle scene for the hook. Never invent discounts or urgency.',
    slides: { min: 4, max: 6 },
  },
  brand: {
    label: { ru: 'Реклама бренда', lv: 'Zīmola reklāma', en: 'Brand advertising' },
    hint: { ru: 'Атмосфера и эмоция, мало текста, бренд и адрес в конце.', lv: 'Atmosfēra un emocijas, maz teksta, zīmols un adrese beigās.', en: 'Mood and emotion, little text, brand and address at the end.' },
    guidance: 'Purpose: build brand awareness and desire. Arc: striking emotional hook → two or three lifestyle scenes showing how life feels with the brand\'s products → closing slide about the store with a soft cta. Text density: very low, short evocative headlines, body often one line. Mostly generated-context scenes in one coherent art direction; products appear in context rather than as cards unless the user links specific ones.',
    slides: { min: 3, max: 5 },
    theme: 'dark',
  },
  education: {
    label: { ru: 'Обучение / советы', lv: 'Apmācība / padomi', en: 'Education / tips' },
    hint: { ru: 'Пошаговые советы, больше текста, без навязчивой продажи.', lv: 'Padomi soli pa solim, vairāk teksta, bez uzbāzīgas pārdošanas.', en: 'Step-by-step tips, more text, no hard sell.' },
    guidance: 'Purpose: teach something useful. Arc: hook naming the problem or question → one numbered tip or step per slide (kicker like "Tip 1" only when the user asked for that count or the count equals the slides, otherwise a topic word) → short summary slide. Text density: medium, body may use two to three short sentences. Use infographic or typographic slides where explanation matters more than a photo; keep the cover visual. Products only as a gentle example; cta optional (save or share), never a hard sale.',
    slides: { min: 7, max: 10 },
    theme: 'light',
  },
  inspiration: {
    label: { ru: 'Идеи и вдохновение', lv: 'Idejas un iedvesma', en: 'Ideas and inspiration' },
    hint: { ru: 'Подборка идей с красивыми сценами.', lv: 'Ideju izlase ar skaistām ainām.', en: 'A collection of ideas with beautiful scenes.' },
    guidance: 'Purpose: inspire with a collection of ideas (for example ways to decorate or use a product). Arc: hook promising ideas → one idea per slide with a vivid generated-context scene and a short how-to body → closing slide inviting to explore the catalogue. Text density: low to medium. Keep every scene in the same art direction.',
    slides: { min: 5, max: 8 },
  },
  comparison: {
    label: { ru: 'Сравнение / выбор', lv: 'Salīdzinājums / izvēle', en: 'Comparison / choosing' },
    hint: { ru: 'Помогает выбрать между вариантами, только по фактам.', lv: 'Palīdz izvēlēties starp variantiem, tikai pēc faktiem.', en: 'Helps choose between options, facts only.' },
    guidance: 'Purpose: help the customer choose between options. Arc: hook naming the choice → one slide per option (product card when linked) stating who it suits best → a slide summarising how to choose → closing cta. Compare only reviewed facts from product evidence or the request; when facts are missing, describe use cases rather than inventing specifications.',
    slides: { min: 4, max: 7 },
    theme: 'light',
  },
  news: {
    label: { ru: 'Новинка / акция', lv: 'Jaunums / akcija', en: 'New arrival / promotion' },
    hint: { ru: 'Анонс новинки или акции, условия только из запроса.', lv: 'Jaunuma vai akcijas paziņojums, nosacījumi tikai no pieprasījuma.', en: 'Announce a launch or offer; terms only from your request.' },
    guidance: 'Purpose: announce a new arrival, event or promotion. Arc: bold announcement hook → what is new (product cards when linked) → details that the user stated (dates, terms, discount) → closing cta. State offer terms, dates and discounts only when they appear in the request or reviewed evidence; otherwise announce without numbers.',
    slides: { min: 3, max: 5 },
  },
};

export function stylePresetGuidance(id: StylePresetId | undefined) {
  return id && id !== 'auto' ? STYLE_PRESETS[id].guidance : undefined;
}

export const DEFAULT_SLIDE_RANGE: SlideRange = { min: 3, max: 4 };

/** Slide count range for a preset, or the usual 3-4 when none is chosen. */
export function presetSlideRange(id: StylePresetId | undefined): SlideRange {
  return (id && STYLE_PRESETS[id].slides) || DEFAULT_SLIDE_RANGE;
}

export function presetThemeTone(id: StylePresetId | undefined) {
  return id ? STYLE_PRESETS[id].theme : undefined;
}
