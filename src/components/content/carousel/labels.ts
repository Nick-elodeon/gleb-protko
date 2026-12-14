/**
 * Words of the carousel screens chosen by a value (slide role, picture strategy, claim source, status, format, template…). Every key is
 * asked literally (the i18n check finds it), never built from the value.
 */
import { t } from "@/i18n";

const pick = (map: Record<string, () => string>, key: string | undefined | null, fallback = "") => (key && map[key] ? map[key]!() : fallback);

/** Round 3: plain roles a person understands — «Первый слайд», «Основной», «Призыв» (not «Зацепка», «Сценарий», «Ответ на сомнение»). */
export const roleLabel = (r: string | undefined) => (r === "hook" ? t("content.cw.role.hook") : r === "cta" ? t("content.cw.role.cta") : r ? t("content.cw.role.main") : "");
export const strategyLabel = (s: string) => pick({
  "catalog-image": () => t("content.cv.strategy.catalog"), "generated-context": () => t("content.cv.strategy.generated"), typographic: () => t("content.cv.strategy.typographic"), infographic: () => t("content.cv.strategy.infographic"),
}, s, s);
export const provenanceLabel = (k: string) => pick({
  "product-evidence": () => t("content.cv.prov.product"), "user-request": () => t("content.cv.prov.request"), "brand-kit": () => t("content.cv.prov.brand"), "generated-claim": () => t("content.cv.prov.generated"),
}, k, k);
export const statusLabel = (s: string) => pick({
  draft: () => t("content.cw.status.draft"), generating: () => t("content.cw.status.generating"), ready: () => t("content.cw.status.ready"), pending_approval: () => t("content.cw.status.pending"),
  approved: () => t("content.cw.status.approved"), scheduled: () => t("content.cw.status.scheduled"), publishing: () => t("content.cw.status.publishing"), published: () => t("content.cw.status.published"),
  failed: () => t("content.cw.status.failed"), rejected: () => t("content.cw.status.rejected"),
}, s, s);
export const formatLabel = (f: string) => pick({ "4:5": () => t("content.cfmt.feed"), "1:1": () => t("content.cfmt.square"), "9:16": () => t("content.cfmt.stories") }, f, f);
export const templateLabel = (id: string) => pick({
  editorial: () => t("content.design.tplEditorial"), "split-panel": () => t("content.design.tplSplitPanel"), "float-card": () => t("content.design.tplFloatCard"), minimal: () => t("content.design.tplMinimal"),
  pop: () => t("content.design.tplPop"), "gallery-frame": () => t("content.design.tplGalleryFrame"), steps: () => t("content.design.tplSteps"), "dark-premium": () => t("content.design.tplDarkPremium"), aurora: () => t("content.design.tplAurora"),
}, id, id);
/** A stored version note («Дизайн: шаблон dark-premium») shows the template by its human name («Дизайн: шаблон Премиум»). */
export const versionNoteLabel = (note: string) => note.replace(/(шаблон )([a-z][a-z-]+)/gu, (_m, w: string, id: string) => `${w}${templateLabel(id)}`);
/** Who made a version: «Изменено по просьбе», «Правка вручную», «Сделано без ИИ», «Возврат к старой версии». */
export const versionSourceLabel = (s: string) => pick({ ai: () => t("content.cw.src.ai"), edit: () => t("content.cw.src.edit"), manual: () => t("content.cw.src.manual"), revert: () => t("content.cw.src.revert") }, s, t("content.cw.src.edit"));
/** SA SUITS: one line on what a look fits. */
export const suitLabel = (id: string) => pick({
  style: () => t("content.dg.suit.style"), editorial: () => t("content.dg.suit.editorial"), "split-panel": () => t("content.dg.suit.splitPanel"), "float-card": () => t("content.dg.suit.floatCard"),
  minimal: () => t("content.dg.suit.minimal"), pop: () => t("content.dg.suit.pop"), "gallery-frame": () => t("content.dg.suit.galleryFrame"), steps: () => t("content.dg.suit.steps"),
  "dark-premium": () => t("content.dg.suit.darkPremium"), aurora: () => t("content.dg.suit.aurora"),
}, id);
/** Round 4: the badge on a slide says what the background is («Фон: ваше фото»), never a bare «Фото» next to the photo. */
export const slideBadgeLabel = (s: string) => pick({ photo: () => t("content.slideSource.badge.photo"), ai: () => t("content.slideSource.badge.ai"), design: () => t("content.slideSource.badge.design") }, s, s);
export const slideSourceLabel = (s: string) => pick({ photo: () => t("content.slideSource.photo"), ai: () => t("content.slideSource.ai"), design: () => t("content.slideSource.design") }, s, s);
export const reasonLabel = (r: string) => pick({
  "hard-to-read": () => t("content.cw.reason.hardToRead"), stripes: () => t("content.cw.reason.stripes"), "stock-look": () => t("content.cw.reason.stockLook"), "product-distorted": () => t("content.cw.reason.productDistorted"),
  "too-much-text": () => t("content.cw.reason.tooMuchText"), "wrong-colours": () => t("content.cw.reason.wrongColours"), dull: () => t("content.cw.reason.dull"), "wrong-font": () => t("content.cw.reason.wrongFont"), overlap: () => t("content.cw.reason.overlap"),
}, r, r);
export const etaLabel = (k: string) => pick({ usual: () => t("content.gen.eta.usual"), minute: () => t("content.gen.eta.minute"), long: () => t("content.gen.eta.long") }, k);
export const errorHintLabel = (k: string) => pick({ limit: () => t("content.gen.hint.limit"), busy: () => t("content.gen.hint.busy"), request: () => t("content.gen.hint.request"), interrupted: () => t("content.gen.hint.interrupted") }, k);
export const stageLabel = (i: number) => [t("content.gen.stage0"), t("content.gen.stage1"), t("content.gen.stage2"), t("content.gen.stage3")][i] ?? "";
export const tabLabel = (k: string) => pick({ text: () => t("content.cw.tab.text"), look: () => t("content.cw.tab.look"), bg: () => t("content.cw.tab.bg"), ai: () => t("content.cw.tab.ai") }, k);
export const axisLabel = (k: string) => pick({ colors: () => t("content.cs.axis.colors"), layout: () => t("content.cs.axis.layout"), photo: () => t("content.cs.axis.photo") }, k);
export const chipWords = () => [t("content.dg.chip1"), t("content.dg.chip2"), t("content.dg.chip3")];

/** Name of a layer on the slide (SA layout-editor `label`): known parts by id, numbered list items, otherwise by kind. */
export function layerLabel(e: { id: string; kind: string }): string {
  const byId = pick({
    headline: () => t("content.le.part.headline"), body: () => t("content.le.part.body"), "brand-name": () => t("content.le.part.kicker"), "cta-label": () => t("content.le.part.ctaLabel"),
    "cta-button": () => t("content.le.part.ctaButton"), counter: () => t("content.le.part.counter"), "brand-address": () => t("content.le.part.address"), "brand-footer": () => t("content.le.part.footer"),
    logo: () => t("content.le.part.logo"), "product-card": () => t("content.le.part.product"), "product-title": () => t("content.le.part.productTitle"), "product-price": () => t("content.le.part.price"),
    "brand-mark": () => t("content.le.part.mark"), base: () => t("content.le.part.base"),
  }, e.id);
  if (byId) return byId;
  const item = /^item-(\d+)$/u.exec(e.id);
  if (item) return t("content.le.part.item", { n: Number(item[1]) });
  return pick({
    text: () => t("content.le.kind.text"), rect: () => t("content.le.kind.rect"), circle: () => t("content.le.kind.circle"), image: () => t("content.le.kind.image"),
    logo: () => t("content.le.kind.logo"), product: () => t("content.le.kind.product"), path: () => t("content.le.kind.path"), pattern: () => t("content.le.kind.pattern"), gradient: () => t("content.le.kind.gradient"),
  }, e.kind, t("content.le.kind.other"));
}
