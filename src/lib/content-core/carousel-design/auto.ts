import { z } from 'zod';
import { bundledFont } from '../carousel-fonts';
import { resolveSlideTheme } from '../carousel-theme';
import { presetThemeTone, type StylePresetId } from '../carousel-style-presets';
import { templateId, type ResolvedDesign, type TemplateId } from './ids';
import { enabledTemplates } from './registry';

/**
 * «Авто»: pick the template that suits the brand, deterministically. Pure and shared by the server and (later) the
 * studio preview. The first result is frozen as the brand's signature so a feed stays consistent (see carousel-design-store).
 */

export type AutoBrand = {
  /** Stable id: breaks ties between brands whose signals are weak or empty. */
  brandId: string;
  name: string;
  /** Kit `context` («what we sell»), keywords and voice text. */
  context?: string;
  keywords?: readonly string[];
  voice?: string;
  website?: string | null;
  colors: readonly string[];
  headingFont?: string;
  hasLogo?: boolean;
};

export type AutoOptions = {
  preset?: StylePresetId;
  /** The request text; only its first 300 characters count. */
  request?: string;
};

export const SIGNAL_KEYS = ['tech', 'shop', 'food', 'luxury', 'beauty', 'edu', 'young', 'craft', 'dark', 'light', 'highSat', 'lowSat', 'serif', 'display', 'sale', 'brand', 'educ', 'inspir', 'compar', 'news', 'media', 'fashion', 'estate', 'arch'] as const;
export type SignalKey = (typeof SIGNAL_KEYS)[number];
export type Signals = Partial<Record<SignalKey, number>>;

/** Word-start stems (RU / LV / EN). A trailing `$` means the whole word. */
const INDUSTRY_STEMS: Record<'tech' | 'shop' | 'food' | 'luxury' | 'beauty' | 'edu' | 'young' | 'craft' | 'media' | 'fashion' | 'estate' | 'arch', readonly string[]> = {
  tech: ['saas', 'software', 'app$', 'apps$', 'ai$', 'нейро', 'платформ', 'сервис', 'автоматиз', 'аналитик', 'crm', 'marketing', 'маркетинг', 'smm', 'соцсет', 'digital', 'programmatūr', 'mārketing', 'platform', 'automat', 'analytic', 'social media'],
  shop: ['shop', 'store', 'магазин', 'каталог', 'товар', 'led$', 'light', 'свет', 'ламп', 'освещ', 'мебел', 'плитк', 'tile', 'veikals', 'apgaism', 'gaism', 'mēbel', 'flīz', 'ремонт', 'строит', 'retail', 'catalog'],
  food: ['food', 'juice', 'сок$', 'сока$', 'соки', 'кофе', 'cafe', 'кафе', 'ресторан', 'пекар', 'bakery', 'напит', 'ēdien', 'sula', 'kafij', 'restaurant'],
  luxury: ['luxury', 'premium', 'jewel', 'ювелир', 'золот', 'watch', 'часы', 'auto$', 'авто$', 'автомоб', 'автосал', 'hotel', 'отель', 'villa', 'вилл', 'парфюм', 'perfum', 'бутик', 'boutique', 'люкс', 'diamond', 'бриллиант'],
  beauty: ['beauty', 'салон', 'spa$', 'clinic', 'клиник', 'космет', 'wellness', 'yoga', 'йога', 'skaist', 'klīnik', 'massage', 'массаж'],
  edu: ['course', 'school', 'курс', 'школ', 'обучен', 'education', 'академ', 'kurs', 'skola', 'apmācīb', 'coach'],
  young: ['kids', 'детск', 'дети$', 'детей', 'детям', 'bērn', 'party', 'праздник', 'event', 'мероприят', 'promo', 'акци', 'festival', 'game', 'gift', 'подар'],
  craft: ['handmade', 'ручн', 'flower', 'florist', 'ziedi', 'студия', 'photo', 'фото', 'travel', 'путеш', 'interior', 'интерьер', 'design', 'дизайн', 'ceļojum'],
  media: ['media', 'медиа', 'blog', 'блог', 'журнал', 'magazine', 'žurnāl', 'издани', 'podcast', 'подкаст', 'consult', 'консалт', 'konsult', 'agency', 'агентств', 'aģentūr', 'newsletter', 'рассылк', 'editorial', 'редакци'],
  fashion: ['fashion', 'мода', 'модн', 'одежд', 'стиль', 'wardrobe', 'apģērb', 'mode$', 'clothing', 'sneaker', 'кроссовк', 'streetwear'],
  estate: ['real estate', 'недвиж', 'nekust', 'realty', 'property', 'apartment', 'квартир', 'dzīvokl', 'housing', 'жиль', 'photo studio', 'фотостуди', 'фотограф', 'photograph', 'fotogr'],
  arch: ['architect', 'архитект', 'arhitekt', 'minimal', 'минимал', 'scandi', 'скандинав', 'concrete', 'бетон'],
};

const norm = (value: string) => value.toLowerCase().normalize('NFC');

function stemHit(text: string, stem: string) {
  const exact = stem.endsWith('$');
  const body = (exact ? stem.slice(0, -1) : stem).trimEnd();
  const escaped = body.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}${exact ? '(?![\\p{L}\\p{N}])' : ''}`, 'u').test(text);
}

function websiteHost(url: string | null | undefined) {
  try { return url ? new URL(url).hostname.replace(/^www\./u, '') : ''; } catch { return ''; }
}

function saturation(hex: string) {
  const channel = (i: number) => parseInt(hex.slice(i, i + 2), 16) / 255;
  const r = channel(1), g = channel(3), b = channel(5);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), light = (max + min) / 2;
  return max === min ? 0 : (max - min) / (1 - Math.abs(2 * light - 1));
}

/** Brand signals, each 0..1. Only the signals that fire are present. */
export function designSignals(brand: AutoBrand, options: AutoOptions = {}): Signals {
  const corpus = norm([brand.name, brand.context ?? '', (brand.keywords ?? []).join(' '), brand.voice ?? '', websiteHost(brand.website), (options.request ?? '').slice(0, 300)].join(' \n '));
  const out: Signals = {};
  for (const key of Object.keys(INDUSTRY_STEMS) as Array<keyof typeof INDUSTRY_STEMS>) {
    const hits = INDUSTRY_STEMS[key].filter(stem => stemHit(corpus, stem)).length;
    if (hits) out[key] = Math.min(3, hits) / 3;
  }
  const colors = brand.colors.filter(color => /^#[0-9a-f]{6}$/iu.test(color));
  if (colors.length) {
    const theme = resolveSlideTheme(colors, presetThemeTone(options.preset));
    out[theme.tone === 'light' ? 'light' : 'dark'] = 1;
    const sat = saturation(theme.accent);
    if (sat >= 0.65) out.highSat = 1; else if (sat < 0.3) out.lowSat = 1;
  }
  const kind = bundledFont(brand.headingFont)?.kind;
  if (kind === 'serif') out.serif = 1; else if (kind === 'display') out.display = 1;
  const preset = options.preset;
  if (preset === 'sale') out.sale = 1;
  else if (preset === 'brand') out.brand = 1;
  else if (preset === 'education') out.educ = 1;
  else if (preset === 'inspiration') out.inspir = 1;
  else if (preset === 'comparison') out.compar = 1;
  else if (preset === 'news') out.news = 1;
  return out;
}

const COLUMNS = SIGNAL_KEYS;
type Row = readonly number[];
/** Plan section 5.2, columns in SIGNAL_KEYS order. A template missing here scores only its base and jitter. */
const MATRIX: Partial<Record<TemplateId, Row>> = {
  //                 tech shop food lux  beau edu  young craft dark light hiS  loS  serif disp sale brand educ insp comp news
  classic:      [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  editorial:    [0, 0, 0, 2, 2, 0, 0, 3, 0, 1, 0, 1, 2, 0, 0, 1, 0, 2, 0, 0],
  'split-panel': [1, 4, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 3, 0, 0, 0, 1, 2],
  'float-card': [2, 1, 2, 0, 2, 0, 1, 0, 0, 1, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1],
  minimal:      [0, 0, 0, 2, 1, 0, 0, 2, 0, 1, 0, 2, 1, 0, 0, 2, 0, 1, 0, 0],
  pop:          [0, 0, 4, 0, 0, 0, 4, 0, 0, 0, 2, 0, 0, 1, 1, 0, 0, 0, 0, 3],
  'gallery-frame': [0, 0, 1, 0, 1, 0, 0, 4, 0, 1, 0, 0, 1, 0, 0, 0, 0, 3, 0, 0],
  steps:        [2, 0, 0, 0, 0, 4, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 5, 0, 3, 0],
  'dark-premium': [0, 1, 0, 4, 4, 0, 0, 0, 2, 0, 0, 1, 1, 0, 0, 3, 0, 0, 0, 0],
  aurora:       [4, 0, 0, 0, 0, 0, 1, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 2],
};
/** Columns media, fashion, estate, arch (the four industry signals added with the editorial, minimal, pop, gallery-frame and premium templates). */
const EXTRA: Partial<Record<TemplateId, Row>> = {
  editorial: [4, 2, 0, 1],
  minimal: [0, 0, 0, 4],
  pop: [0, 3, 0, 0],
  'gallery-frame': [0, 2, 4, 1],
  'dark-premium': [0, 1, 1, 0],
  steps: [1, 0, 0, 0],
};
const BASE: Partial<Record<TemplateId, number>> = { classic: 0.5 };

/** 32-bit FNV-1a. */
export function fnv1a(text: string) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { hash ^= text.charCodeAt(i); hash = Math.imul(hash, 0x01000193) >>> 0; }
  return hash >>> 0;
}

/** Up to 0.9: strong signals (>= 3 points) always dominate; weak or empty ones are decided by the brand hash. */
export const jitter = (brandId: string, template: TemplateId) => 0.9 * (fnv1a(`${brandId}:${template}`) % 1000) / 1000;

export type Ranked = { template: TemplateId; score: number; /** Signals that contributed, largest first. */ reasons: SignalKey[] };

/** Enabled templates, best first. `candidates` exists for tests; production uses the registry's enabled set. */
export function rankTemplates(brand: AutoBrand, options: AutoOptions = {}, candidates: readonly TemplateId[] = enabledTemplates().map(item => item.id)): Ranked[] {
  const signals = designSignals(brand, options);
  return candidates.map(template => {
    const row = [...(MATRIX[template] ?? []), ...Array(Math.max(0, 20 - (MATRIX[template]?.length ?? 0))).fill(0), ...(EXTRA[template] ?? [])];
    const parts = COLUMNS.map((key, i) => ({ key, points: (row[i] ?? 0) * (signals[key] ?? 0) })).filter(part => part.points > 0).sort((a, b) => b.points - a.points);
    const score = parts.reduce((sum, part) => sum + part.points, 0) + (BASE[template] ?? 0) + jitter(brand.brandId, template);
    return { template, score, reasons: parts.map(part => part.key) };
  }).sort((a, b) => b.score - a.score || a.template.localeCompare(b.template));
}

/** What is saved on the brand so «Авто» gives the same look every time. */
export const designSignature = z.object({
  template: templateId,
  /** Every template that competed, best first (the re-roll walks this list). */
  ranked: z.array(templateId).min(1).max(16),
  at: z.string().datetime(),
}).strict();
export type DesignSignature = z.infer<typeof designSignature>;

export function newSignature(ranking: readonly Ranked[], at = new Date()): DesignSignature {
  return { template: ranking[0].template, ranked: ranking.map(item => item.template), at: at.toISOString() };
}

export type AutoResult = {
  design: ResolvedDesign;
  signature: DesignSignature;
  /** True when the signature was already saved and is only reused; false when it is new and should be saved. */
  reused: boolean;
  reasons: SignalKey[];
};

/**
 * «Авто» for one request. A saved signature whose template is still enabled wins (consistent feed);
 * otherwise the ranking decides and the winner becomes the new signature.
 */
export function resolveAutoDesign(brand: AutoBrand, options: AutoOptions = {}, signature?: DesignSignature, now = new Date()): AutoResult {
  const enabled = new Set<TemplateId>(enabledTemplates().map(item => item.id));
  const ranking = rankTemplates(brand, options);
  if (signature && enabled.has(signature.template)) {
    return { design: { template: signature.template }, signature, reused: true, reasons: ranking.find(item => item.template === signature.template)?.reasons ?? [] };
  }
  const fresh = newSignature(ranking, now);
  return { design: { template: fresh.template }, signature: fresh, reused: false, reasons: ranking[0].reasons };
}

/** «Another look»: the next enabled template in the saved ranking (wraps around). A signature from an older registry is repaired. */
export function rerollSignature(brand: AutoBrand, options: AutoOptions, signature: DesignSignature | undefined, now = new Date()): DesignSignature {
  const enabled = new Set<TemplateId>(enabledTemplates().map(item => item.id));
  const base = signature && signature.ranked.some(id => enabled.has(id)) ? signature : newSignature(rankTemplates(brand, options), now);
  const ranked = [...base.ranked.filter(id => enabled.has(id)), ...[...enabled].filter(id => !base.ranked.includes(id))];
  const at = ranked.indexOf(base.template);
  return { template: ranked[(at + 1) % ranked.length], ranked, at: now.toISOString() };
}

/** A fixed choice for this brand (the person picked a look for every future «Авто»). */
export function pinSignature(brand: AutoBrand, options: AutoOptions, signature: DesignSignature | undefined, template: TemplateId, now = new Date()): DesignSignature {
  const ranked = (signature?.ranked.length ? signature.ranked : rankTemplates(brand, options).map(item => item.template));
  return { template, ranked: ranked.includes(template) ? ranked : [template, ...ranked], at: now.toISOString() };
}

const REASON_LABELS: Record<SignalKey, { ru: string; en: string; lv: string }> = {
  tech: { ru: 'сервис и технологии', en: 'tech and software', lv: 'tehnoloģijas un serviss' },
  shop: { ru: 'магазин', en: 'retail', lv: 'veikals' },
  food: { ru: 'еда и напитки', en: 'food and drink', lv: 'ēdiens un dzērieni' },
  luxury: { ru: 'премиум', en: 'premium', lv: 'premium' },
  beauty: { ru: 'красота и забота', en: 'beauty and care', lv: 'skaistums un aprūpe' },
  edu: { ru: 'обучение', en: 'education', lv: 'izglītība' },
  young: { ru: 'события и акции', en: 'events and promos', lv: 'pasākumi un akcijas' },
  craft: { ru: 'студия и дизайн', en: 'studio and design', lv: 'studija un dizains' },
  dark: { ru: 'тёмная палитра бренда', en: 'dark brand palette', lv: 'tumša zīmola palete' },
  light: { ru: 'светлая палитра бренда', en: 'light brand palette', lv: 'gaiša zīmola palete' },
  highSat: { ru: 'яркие цвета бренда', en: 'vivid brand colours', lv: 'spilgtas zīmola krāsas' },
  lowSat: { ru: 'спокойные цвета бренда', en: 'calm brand colours', lv: 'mierīgas zīmola krāsas' },
  serif: { ru: 'шрифт с засечками', en: 'serif font', lv: 'serifu burti' },
  display: { ru: 'акцидентный шрифт', en: 'display font', lv: 'izteiksmīgs burtu veids' },
  sale: { ru: 'цель: продажа', en: 'goal: sale', lv: 'mērķis: pārdošana' },
  brand: { ru: 'цель: бренд', en: 'goal: brand', lv: 'mērķis: zīmols' },
  educ: { ru: 'цель: обучение', en: 'goal: education', lv: 'mērķis: apmācība' },
  inspir: { ru: 'цель: вдохновение', en: 'goal: inspiration', lv: 'mērķis: iedvesma' },
  compar: { ru: 'цель: сравнение', en: 'goal: comparison', lv: 'mērķis: salīdzinājums' },
  news: { ru: 'цель: новости', en: 'goal: news', lv: 'mērķis: jaunumi' },
  media: { ru: 'медиа и консалтинг', en: 'media and consulting', lv: 'mediji un konsultācijas' },
  fashion: { ru: 'мода и стиль', en: 'fashion and style', lv: 'mode un stils' },
  estate: { ru: 'недвижимость и фото', en: 'real estate and photo', lv: 'nekustamais īpašums un foto' },
  arch: { ru: 'архитектура и минимализм', en: 'architecture and minimalism', lv: 'arhitektūra un minimālisms' },
};

/** "Магазин + тёмная палитра бренда": the two largest contributions, or '' when nothing but the brand hash decided. */
export function explainReasons(reasons: readonly SignalKey[], locale: 'ru' | 'en' | 'lv') {
  const text = reasons.slice(0, 2).map(key => REASON_LABELS[key][locale]);
  return text.length ? text[0].charAt(0).toUpperCase() + text[0].slice(1) + text.slice(1).map(item => ` + ${item}`).join('') : '';
}
