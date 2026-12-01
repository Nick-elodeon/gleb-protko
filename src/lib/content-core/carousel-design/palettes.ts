import type { PaletteId } from './ids';

export type Palette = {
  id: PaletteId;
  name: { ru: string; en: string; lv: string };
  tone: 'light' | 'dark';
  background: string;
  accent: string;
  secondary: string;
  /** Accent used for words and small text on the background when the raw accent would not read. */
  accentInk?: string;
};

/** Curated "juicy" colour modes. They live on the carousel, never in the brand kit. */
export const PALETTES: readonly Palette[] = [
  { id: 'orange-zest', name: { ru: 'Апельсин', en: 'Orange zest', lv: 'Apelsīns' }, tone: 'light', background: '#FFF3E0', accent: '#FF6B00', secondary: '#FFB800', accentInk: '#B84700' },
  { id: 'lime-fizz', name: { ru: 'Лайм', en: 'Lime fizz', lv: 'Laims' }, tone: 'light', background: '#F7FFE0', accent: '#5DBB00', secondary: '#FFE600', accentInk: '#3B7A00' },
  { id: 'watermelon', name: { ru: 'Арбуз', en: 'Watermelon', lv: 'Arbūzs' }, tone: 'light', background: '#FFF0F3', accent: '#E11D48', secondary: '#16A34A', accentInk: '#C0153A' },
  { id: 'mango', name: { ru: 'Манго', en: 'Mango', lv: 'Mango' }, tone: 'light', background: '#FFFAE5', accent: '#E08600', secondary: '#D62F33', accentInk: '#9F5400' },
  { id: 'berry-pop', name: { ru: 'Ягоды', en: 'Berry pop', lv: 'Ogas' }, tone: 'dark', background: '#2B0A3D', accent: '#FF2E88', secondary: '#FFD43B' },
  { id: 'blueberry', name: { ru: 'Черника', en: 'Blueberry', lv: 'Mellene' }, tone: 'dark', background: '#0D1B4C', accent: '#5B8CFF', secondary: '#FFC83D' },
  { id: 'lagoon', name: { ru: 'Лагуна', en: 'Lagoon', lv: 'Lagūna' }, tone: 'dark', background: '#062C30', accent: '#00D1B2', secondary: '#FF7A59' },
  { id: 'electric-ink', name: { ru: 'Неон-чернила', en: 'Electric ink', lv: 'Elektriskā tinte' }, tone: 'dark', background: '#0B1020', accent: '#7C6CFF', secondary: '#00D4FF' },
  { id: 'noir-gold', name: { ru: 'Ночное золото', en: 'Noir gold', lv: 'Nakts zelts' }, tone: 'dark', background: '#0E1013', accent: '#D4AF37', secondary: '#8C6D1F' },
  { id: 'sage-cream', name: { ru: 'Шалфей', en: 'Sage cream', lv: 'Salvija' }, tone: 'light', background: '#F3F0E8', accent: '#2F6F5E', secondary: '#D9A441' },
];

export function paletteById(id: PaletteId | undefined): Palette | undefined {
  return id ? PALETTES.find(item => item.id === id) : undefined;
}

/** Palettes in the order a template recommends them; the first one is the default for the juicy mode. */
export const RECOMMENDED_PALETTES: Partial<Record<string, readonly PaletteId[]>> = {
  'pop': ['orange-zest', 'berry-pop', 'lime-fizz', 'watermelon'],
  'split-panel': ['mango', 'blueberry', 'lagoon'],
  'float-card': ['lagoon', 'watermelon', 'electric-ink'],
  'aurora': ['electric-ink', 'berry-pop', 'lagoon'],
  'steps': ['blueberry', 'sage-cream', 'orange-zest'],
  'editorial': ['sage-cream', 'mango', 'noir-gold'],
  'minimal': ['sage-cream', 'mango'],
  'gallery-frame': ['watermelon', 'mango', 'lime-fizz'],
  'dark-premium': ['noir-gold', 'electric-ink'],
};
