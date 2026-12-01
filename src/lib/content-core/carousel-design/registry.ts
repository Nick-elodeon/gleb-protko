import type { DesignInput } from './common';
import type { SlideLayout } from '../carousel-layout';
import type { PaletteId, TemplateId } from './ids';
import { RECOMMENDED_PALETTES } from './palettes';
import { buildAurora } from './templates/aurora';
import { buildDarkPremium } from './templates/dark-premium';
import { buildEditorial } from './templates/editorial';
import { buildGalleryFrame } from './templates/gallery-frame';
import { buildMinimal } from './templates/minimal';
import { buildPop } from './templates/pop';
import { buildFloatCard } from './templates/float-card';
import { buildSplitPanel } from './templates/split-panel';
import { buildSteps } from './templates/steps';

export type TemplateEntry = {
  id: TemplateId;
  name: { ru: string; en: string; lv: string };
  mood: { ru: string; en: string; lv: string };
  /** Only enabled templates can be chosen or picked by Auto. */
  enabled: boolean;
  recommendedPalettes: readonly PaletteId[];
  /** Absent for `classic`, which is the unchanged house builder. */
  build?: (input: DesignInput) => SlideLayout;
};

const recommended = (id: TemplateId) => RECOMMENDED_PALETTES[id] ?? [];

export const TEMPLATES: readonly TemplateEntry[] = [
  { id: 'classic', name: { ru: 'Классика', en: 'Classic', lv: 'Klasika' }, mood: { ru: 'привычно, надёжно', en: 'familiar, safe', lv: 'pierasts, drošs' }, enabled: true, recommendedPalettes: [] },
  { id: 'editorial', name: { ru: 'Журнал', en: 'Magazine', lv: 'Žurnāls' }, mood: { ru: 'печатный журнал', en: 'printed magazine', lv: 'drukāts žurnāls' }, enabled: true, recommendedPalettes: recommended('editorial'), build: buildEditorial },
  { id: 'split-panel', name: { ru: 'Сплит', en: 'Split', lv: 'Sadalījums' }, mood: { ru: 'чётко, надёжно', en: 'solid, clear', lv: 'skaidri, uzticami' }, enabled: true, recommendedPalettes: recommended('split-panel'), build: buildSplitPanel },
  { id: 'float-card', name: { ru: 'Карточка', en: 'Floating card', lv: 'Kartīte' }, mood: { ru: 'дружелюбно, как в приложении', en: 'friendly, app-like', lv: 'draudzīgi, kā lietotnē' }, enabled: true, recommendedPalettes: recommended('float-card'), build: buildFloatCard },
  { id: 'minimal', name: { ru: 'Воздух', en: 'Minimal', lv: 'Minimālisms' }, mood: { ru: 'тихо, дорого', en: 'quiet, premium', lv: 'kluss, dārgs' }, enabled: true, recommendedPalettes: recommended('minimal'), build: buildMinimal },
  { id: 'pop', name: { ru: 'Сочный поп', en: 'Pop', lv: 'Pops' }, mood: { ru: 'ярко, игриво', en: 'loud, playful', lv: 'spilgti, rotaļīgi' }, enabled: true, recommendedPalettes: recommended('pop'), build: buildPop },
  { id: 'gallery-frame', name: { ru: 'Рамка', en: 'Photo frame', lv: 'Foto rāmis' }, mood: { ru: 'тёплая рамка', en: 'warm, tactile', lv: 'silts, taustāms' }, enabled: true, recommendedPalettes: recommended('gallery-frame'), build: buildGalleryFrame },
  { id: 'steps', name: { ru: 'Шаги', en: 'Steps', lv: 'Soļi' }, mood: { ru: 'структурно, понятно', en: 'clear, structured', lv: 'strukturēti, skaidri' }, enabled: true, recommendedPalettes: recommended('steps'), build: buildSteps },
  { id: 'dark-premium', name: { ru: 'Премиум', en: 'Premium noir', lv: 'Premium' }, mood: { ru: 'тихая роскошь', en: 'quiet luxury', lv: 'klusa greznība' }, enabled: true, recommendedPalettes: recommended('dark-premium'), build: buildDarkPremium },
  { id: 'aurora', name: { ru: 'Аврора', en: 'Aurora glass', lv: 'Aurora' }, mood: { ru: 'свечение, стекло', en: 'glow, glass', lv: 'mirdzums, stikls' }, enabled: true, recommendedPalettes: recommended('aurora'), build: buildAurora },
];

export function templateEntry(id: string | undefined): TemplateEntry | undefined {
  return TEMPLATES.find(item => item.id === id);
}

export const enabledTemplates = () => TEMPLATES.filter(item => item.enabled);
