/**
 * Quality of a carousel version (rows 13, 14; no AI): content-core GP checks over the composition + slide lint over the layers.
 * Stored in `posts.quality`, shown on the approval card as `checks` (Russian labels) and re-computed after any edit.
 */
import { assessGpCarousel, ISSUE_LABEL, lintSlideLayouts, type CarouselComposition } from "@/lib/content-core";
import type { QualityIssue } from "@/lib/content-core/carousel-quality-gate";
import type { SlideLayer } from "./render";

export type PostIssue = { code: string; severity: "block" | "warn"; slide?: number; label: string; detail: string };
export type PostQuality = { pass: boolean; blocks: PostIssue[]; warns: PostIssue[]; version: number; at: string };

export const LINT_LABEL: Record<string, string> = {
  MIN_FONT: "Слишком мелкий шрифт", MIXED_SCRIPT: "Смешаны кириллица и латиница в слове", TEXT_OVERFLOW: "Текст не помещается", TEXT_OVERLAP: "Тексты наезжают друг на друга",
  LOGO_OVERLAP: "Логотип перекрыт", SAFE_ZONE: "Текст у самого края", HEADLINE_LONG: "Длинный заголовок", BODY_LONG: "Много текста на слайде", HIERARCHY: "Заголовок почти не крупнее текста",
  NO_BRAND_COLOR: "Нет цветов бренда", PRODUCT_SLIDE_WITHOUT_PRODUCT: "Слайд про товар без фото товара", CTA_WITHOUT_ADDRESS: "Призыв без адреса или ссылки",
  COUNTER_SEQUENCE: "Сбита нумерация слайдов", ACCENT_INCONSISTENT: "Акцентные слова выглядят по-разному",
};

/** Price / discount / urgency wording is the person's own call in a hand-made version: warning, not a stop. */
const SOFT_FOR_HUMAN = new Set(["DISCOUNT_WITHOUT_SALE", "FAKE_URGENCY", "PRICE_NOT_SUPPLIED"]);
const LINT_BLOCKS = new Set(["TEXT_OVERFLOW"]);

export function assessVersion(o: {
  composition: CarouselComposition; caption: string; layers: SlideLayer[]; version: number; manual: boolean; brandColors: string[];
  brief: Parameters<typeof assessGpCarousel>[2];
}): PostQuality {
  const report = assessGpCarousel(o.composition, o.caption, o.brief);
  const issues: PostIssue[] = report.issues.map((i: QualityIssue) => ({
    code: i.code, slide: i.slide, detail: i.detail, label: ISSUE_LABEL[i.code] ?? i.code,
    severity: o.manual && SOFT_FOR_HUMAN.has(i.code) ? "warn" : i.severity,
  }));
  const lint = lintSlideLayouts(o.layers.map((l) => l.layout), { brandColors: o.brandColors, slides: o.composition.slides.map((s) => ({ role: s.role, strategy: s.visual.strategy })) });
  for (const l of lint) {
    if (issues.some((i) => i.code === l.rule && i.slide === l.slide)) continue;
    issues.push({ code: l.rule, slide: l.slide, severity: LINT_BLOCKS.has(l.rule) && l.severity === "error" ? "block" : "warn", label: LINT_LABEL[l.rule] ?? l.rule, detail: l.element ?? "" });
  }
  for (const l of o.layers) if (l.overflow) issues.push({ code: "TEXT_CUT", slide: l.slide, severity: "warn", label: "Текст сокращён под макет", detail: l.note ?? "" });
  const blocks = issues.filter((i) => i.severity === "block"), warns = issues.filter((i) => i.severity === "warn");
  return { pass: blocks.length === 0, blocks, warns, version: o.version, at: new Date().toISOString() };
}

/** Approval-card lines (`ApprovalCheck` = label + ok). Blocks first, then up to 6 warnings. */
export function qualityChecks(q: PostQuality | null | undefined): { label: string; ok: boolean }[] {
  if (!q) return [{ label: "Проверка качества карусели ещё не выполнялась", ok: false }];
  const line = (i: PostIssue, mark: string) => ({ label: `${mark}${i.label}${i.slide ? ` (слайд ${i.slide})` : ""}`, ok: false });
  const out = [...q.blocks.map((i) => line(i, "Стоп: ")), ...q.warns.slice(0, 6).map((i) => line(i, ""))];
  return out.length ? out : [{ label: "Проверки качества карусели пройдены", ok: true }];
}
