import type { FontResolver } from '../carousel-layout';
import type { DesignInput } from './common';
import type { PaletteId, SlideKind, SlidePosition, TemplateId } from './ids';

/** Sample brands and copy for tests and the visual QA script. Not used by production code. */
export type SampleKit = { id: string; name: string; colors: string[]; site: string; address: string; headingFont?: string; bodyFont?: string };

export const SAMPLE_KITS: Record<string, SampleKit> = {
  euroled: { id: 'euroled', name: 'Euroled', colors: ['#399A3C', '#FAB712'], site: 'https://euroled.lv', address: 'Brīvības iela 100, Rīga' },
  madgrow: { id: 'madgrow', name: 'Madgrow', colors: ['#14103A', '#7C5CFF', '#2DD4BF'], site: 'https://madgrow.lv', address: 'Rīga · online' },
  'plan-blue': { id: 'plan-blue', name: 'Madgrow', colors: ['#0F172A', '#3D6BFF', '#38B67A'], site: 'https://madgrow.lv', address: 'Rīga · online' },
  'light-cream': { id: 'light-cream', name: 'Dārza Telpa', colors: ['#F4EFE6', '#C2452D', '#2F5D50'], site: 'https://darzatelpa.lv', address: 'Dārzu iela 12, Jūrmala' },
};

export type CopySet = { id: string; headline: string; body: string; kicker: string; accent: string; cta: string; product: { title: string; price: string } };

export const SAMPLE_COPY: Record<string, CopySet> = {
  'ru-typical': { id: 'ru-typical', headline: 'Свет, который продаёт', body: 'Правильное освещение витрины и зала заметно увеличивает продажи уже в первый месяц.', kicker: 'Освещение', accent: 'продаёт', cta: 'Написать нам', product: { title: 'Светодиодная панель 60×60, 40 Вт', price: '24,90 €' } },
  'lv-typical': { id: 'lv-typical', headline: 'Gaisma, kas pārdod', body: 'Pareizs veikala apgaismojums ņemami palielina pārdošanu jau pirmajā mēnesī, ķēķa un ēdamzāles zonās arī.', kicker: 'Apgaismojums', accent: 'pārdod', cta: 'Rakstīt mums', product: { title: 'LED panelis 60×60, 40 W', price: '24,90 €' } },
  'en-typical': { id: 'en-typical', headline: 'Content that sells', body: 'Plan a month of posts in minutes and keep every slide on brand without a designer.', kicker: 'Social media', accent: 'sells', cta: 'Start free', product: { title: 'LED panel 60×60, 40 W', price: '€24.90' } },
  'ru-short': { id: 'ru-short', headline: 'Три простых шага', body: '', kicker: 'Старт', accent: 'простых', cta: 'Начать', product: { title: 'LED панель', price: '24,90 €' } },
  'ru-stress': { id: 'ru-stress', headline: 'Превратите витрину в место, куда хочется зайти', body: 'Свет, цвет и порядок на полках работают вместе: покупатель задерживается дольше, берёт больше и возвращается снова.', kicker: 'Витрина и свет для магазина', accent: 'хочется', cta: 'Получить бесплатную консультацию', product: { title: 'Подвесной светодиодный светильник для торгового зала, 120 Вт, нейтральный белый', price: '1 249,90 €' } },
  'lv-stress': { id: 'lv-stress', headline: 'Pārvērtiet skatlogu vietā, kurp gribas ienākt', body: 'Gaisma, krāsa un kārtība plauktos darbojas kopā: pircējs uzkavējas ilgāk, nopērk vairāk un atgriežas.', kicker: 'Veikala skatlogs un gaisma', accent: 'gribas', cta: 'Saņemt bezmaksas konsultāciju', product: { title: 'Piekarināms LED gaismeklis tirdzniecības zālei, 120 W, neitrāli balts', price: '1 249,90 €' } },
  /** The copy of the reported aurora bug (cover body next to the round arrow), with a body long enough to reach it. */
  'en-owner': { id: 'en-owner', headline: 'Your month of posts, planned', body: 'Small businesses are moving Instagram planning into one monthly session: captions, stories and replies in a single sitting. Here is why.', kicker: 'Social media', accent: 'planned', cta: 'Start free', product: { title: 'LED panel 60×60, 40 W', price: '€24.90' } },
  /** Long single words (Latvian, Russian): the hardest case for wrapping. */
  'lv-words': { id: 'lv-words', headline: 'Apgaismojumsistēmu uzstādīšana veikaliem', body: 'Elektroiekārtu pārkvalifikācijas pakalpojumi uzņēmumiem un iedzīvotājiem visā Latvijā, bezmaksas konsultācijas.', kicker: 'Apgaismojums veikaliem', accent: 'uzstādīšana', cta: 'Saņemt bezmaksas konsultāciju', product: { title: 'Piekarināms LED gaismeklis tirdzniecības zālei, 120 W, neitrāli balts', price: '1 249,90 €' } },
  'ru-words': { id: 'ru-words', headline: 'Нанотехнологические решения для вашего бизнеса', body: 'Электрооборудование высокотехнологичных производственных предприятий и жизнеобеспечивающие системы.', kicker: 'Высокотехнологичные решения', accent: 'решения', cta: 'Получить консультацию', product: { title: 'Подвесной светодиодный светильник для торгового зала, 120 Вт', price: '1 249,90 €' } },
};

export type SampleOptions = { kit: SampleKit; kind: SlideKind; position: SlidePosition; copy: CopySet; template?: TemplateId; palette?: PaletteId; fonts?: FontResolver; cta?: boolean; logo?: boolean; total?: number };

/** One slide input for a kit × kind × position; the closing slide carries the CTA and the contact line. */
export function sampleInput(o: SampleOptions): DesignInput {
  const total = o.total ?? 5;
  const index = o.position === 'cover' ? 0 : o.position === 'middle' ? 2 : total - 1;
  const site = o.kit.site.replace(/^https?:\/\//u, '');
  return {
    headline: o.copy.headline, body: o.copy.body, role: o.position === 'cover' ? 'hook' : o.position === 'closing' ? 'cta' : 'point',
    strategy: o.kind === 'S' ? 'typographic' : o.kind === 'P' ? 'generated-context' : 'catalog-image',
    brandName: o.kit.name, colors: o.kit.colors, index, total, hasBackgroundImage: o.kind !== 'S',
    ...(o.kit.headingFont ? { headingFont: o.kit.headingFont } : {}), ...(o.kit.bodyFont ? { bodyFont: o.kit.bodyFont } : {}),
    ...(o.fonts ? { fonts: o.fonts } : {}),
    kicker: o.copy.kicker, accentWords: [o.copy.accent],
    ...((o.cta ?? o.position === 'closing') ? { cta: o.copy.cta } : {}),
    ...(o.kind !== 'S' && o.copy.product ? { product: o.copy.product } : {}),
    address: o.kit.address, site,
    ...(o.logo ? { logoAssetId: 'logo0123456789' } : {}),
    ...(o.template ? { design: { template: o.template, ...(o.palette ? { palette: o.palette } : {}) } } : {}),
  };
}
