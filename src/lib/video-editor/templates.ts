/**
 * Eight composition templates (SA F22) and montage kits. A template turns the person's own fields into plaques placed
 * on the clip's timeline; it never writes numbers or claims of its own (price, offer text, review are fields).
 */
import type { MontageProject, Overlay, OverlayKind } from "@/lib/montage/types";
import { DEFAULT_POS } from "@/lib/montage/plan-schema";
import { applyStyleTweak } from "@/lib/montage/style-tweak";

export const TEMPLATE_IDS = ["product", "benefits", "selection", "offer", "before_after", "tip", "review", "story"] as const;
export type TemplateId = (typeof TEMPLATE_IDS)[number];

export type TemplateFields = {
  brand?: string; title?: string; subtitle?: string; price?: string; priceNote?: string;
  items?: string[]; before?: string; after?: string; quote?: string; author?: string;
  cta?: string; address?: string; domain?: string;
};
export type FieldKey = keyof TemplateFields;
export const TEMPLATES: Record<TemplateId, { name: string; hint: string; fields: FieldKey[] }> = {
  product: { name: "Товар", hint: "Заголовок, цена, призыв", fields: ["brand", "title", "price", "priceNote", "cta", "address"] },
  benefits: { name: "Преимущества", hint: "Заголовок и до трёх пунктов", fields: ["brand", "title", "items", "cta"] },
  selection: { name: "Подборка", hint: "Заголовок и список", fields: ["brand", "title", "items", "cta"] },
  offer: { name: "Предложение", hint: "Условие, цена, срок", fields: ["brand", "title", "price", "priceNote", "cta", "domain"] },
  before_after: { name: "До / после", hint: "Два состояния", fields: ["brand", "title", "before", "after", "cta"] },
  tip: { name: "Совет", hint: "Тема и шаги", fields: ["brand", "title", "items", "cta"] },
  review: { name: "Отзыв", hint: "Цитата и автор (только настоящий отзыв)", fields: ["brand", "quote", "author", "cta"] },
  story: { name: "История бренда", hint: "Бренд, фраза, контакты", fields: ["brand", "title", "subtitle", "cta", "address", "domain"] },
};
export const FIELD_LABEL: Record<FieldKey, string> = {
  brand: "Бренд (подпись над заголовком)", title: "Заголовок", subtitle: "Вторая строка", price: "Цена или условие (как в брифе)", priceNote: "Пояснение к цене",
  items: "Пункты (по одному в строке)", before: "Было", after: "Стало", quote: "Цитата", author: "Автор", cta: "Призыв в конце", address: "Адрес", domain: "Сайт",
};

type Slot = { kind: OverlayKind; at: number; hold: number; o: Partial<Overlay> & { text: string } };
const cut = (s: string | undefined, n: number) => (s ?? "").replace(/\s+/gu, " ").trim().slice(0, n);
const lines = (items: string[] | undefined, max: number) => (items ?? []).map((s) => cut(s, 34)).filter(Boolean).slice(0, max);

function slots(id: TemplateId, f: TemplateFields, d: number): Slot[] {
  const brand = cut(f.brand, 40) || undefined;
  const title = cut(f.title, 44);
  const out: Slot[] = [];
  const hook = (text: string) => text && out.push({ kind: "hook", at: 0.1, hold: 2.6, o: { text: text.toUpperCase().replace(/ /u, "\n"), tag: brand } });
  const end = () => {
    const parts = [cut(f.cta, 40), cut(f.address, 60), cut(f.domain, 40)].filter(Boolean);
    // never an end card (owner's rule): the call to action is a small label in the middle of the video, while the person still watches
    if (parts.length) out.push({ kind: "iconlabel", at: Math.max(0, d * 0.62), hold: 2.6, o: { text: parts.join(" · ").slice(0, 60), icon: "map-pin" } });
  };
  switch (id) {
    case "product": hook(title); if (f.price) out.push({ kind: "price", at: d * 0.42, hold: 2.4, o: { text: cut(f.price, 20), chip: cut(f.priceNote, 40) || undefined } }); end(); break;
    case "offer": hook(title); if (f.price) out.push({ kind: "price", at: d * 0.4, hold: 2.8, o: { text: cut(f.price, 20), chip: cut(f.priceNote, 40) || undefined } }); end(); break;
    case "benefits": hook(title); lines(f.items, 3).forEach((t, i, a) => out.push({ kind: "iconlabel", at: d * (0.25 + (0.5 * i) / Math.max(1, a.length)), hold: 2.2, o: { text: t, icon: ["circle-check", "badge-check", "star"][i] } })); end(); break;
    case "selection": hook(title); { const l = lines(f.items, 3); if (l.length) out.push({ kind: "list", at: d * 0.3, hold: 4, o: { text: l.join("\n") } }); } end(); break;
    case "tip": hook(title); { const l = lines(f.items, 3); if (l.length) out.push({ kind: "list", at: d * 0.3, hold: 4, o: { text: l.join("\n") } }); } end(); break;
    case "before_after":
      hook(title);
      if (f.before) out.push({ kind: "iconlabel", at: d * 0.22, hold: 2.4, o: { text: `Было: ${cut(f.before, 28)}`, icon: "clock" } });
      if (f.after) out.push({ kind: "iconlabel", at: d * 0.58, hold: 2.4, o: { text: `Стало: ${cut(f.after, 28)}`, icon: "arrow-right" } });
      end(); break;
    case "review":
      if (f.quote) out.push({ kind: "scene", at: d * 0.2, hold: 4.5, o: { text: cut(f.quote, 120), tag: brand, sub: cut(f.author, 60) || undefined, diagram: "none" } });
      end(); break;
    case "story": hook(title || brand || ""); if (f.subtitle) out.push({ kind: "scene", at: d * 0.35, hold: 4, o: { text: cut(f.subtitle, 100), tag: brand, diagram: "none" } }); end(); break;
  }
  return out;
}

/** Plaques of a template for a clip of `duration` seconds: inside the clip, in order, never overlapping. */
export function templateOverlays(id: TemplateId, fields: TemplateFields, duration: number, minGap = 0.6): Overlay[] {
  const made: Overlay[] = [];
  let cursor = 0;
  for (const s of slots(id, fields, duration).sort((a, b) => a.at - b.at)) {
    const start = Math.max(s.at, cursor);
    const end = Math.min(duration, start + s.hold);
    if (end - start < 1) continue;
    made.push({ id: `o${made.length}`, kind: s.kind, start: +start.toFixed(2), end: +end.toFixed(2), ...DEFAULT_POS[s.kind], ...s.o, source: { rule: `template:${id}` } });
    cursor = end + minGap;
  }
  return made;
}

export const applyTemplate = (p: MontageProject, id: TemplateId, fields: TemplateFields): MontageProject => ({ ...p, overlays: templateOverlays(id, fields, p.duration, p.style.minGap) });

export const MONTAGE_KITS = {
  classic: { name: "Классика", hint: "Фразы по ходу речи", look: "phrase", group: "phrase" },
  dynamic: { name: "Динамика", hint: "По слову, крупно", look: "word", group: "word" },
  karaoke: { name: "Караоке", hint: "Подсветка слова", look: "karaoke", group: "phrase" },
  block: { name: "Блок", hint: "Строки на плашке", look: "block", group: "sentence" },
} as const;
export type KitId = keyof typeof MONTAGE_KITS;

export function applyKit(p: MontageProject, kit: KitId): MontageProject {
  const k = MONTAGE_KITS[kit];
  return applyStyleTweak(p, { look: k.look, group: k.group }).project;
}
