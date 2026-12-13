/**
 * Quality of a carousel version (rows 13, 14; no AI): content-core GP checks over the composition + slide lint over the layers.
 * Stored in `posts.quality`, shown on the approval card as `checks` (Russian labels) and re-computed after any edit.
 */
import { assessGpCarousel, ISSUE_LABEL, lintSlideLayouts, type CarouselComposition } from "@/lib/content-core";
import type { QualityIssue } from "@/lib/content-core/carousel-quality-gate";
import type { SlideLayer } from "./render";
import { t } from "@/i18n";
import { languageLeak } from "../language-guard";
import { elementName } from "../editor/element-name";

const LANG_LEAK_LABEL = "Русские слова в тексте на другом языке";

export type PostIssue = { code: string; severity: "block" | "warn"; slide?: number; label: string; detail: string };
export type PostQuality = { pass: boolean; blocks: PostIssue[]; warns: PostIssue[]; version: number; at: string };

export const LINT_LABEL: Record<string, string> = {
  get MIN_FONT() { return t("content.checks.slishkomMelkiyShrift"); }, get MIXED_SCRIPT() { return t("content.checks.smeshanyKirillicaILatinica"); }, get TEXT_OVERFLOW() { return t("content.checks.tekstNePomeschaetsya"); }, get TEXT_OVERLAP() { return t("content.checks.tekstyNaezzhayutDrugNa"); },
  get LOGO_OVERLAP() { return t("content.checks.logotipPerekryt"); }, get SAFE_ZONE() { return t("content.checks.tekstUSamogoKraya"); }, get HEADLINE_LONG() { return t("content.checks.dlinnyyZagolovok"); }, get BODY_LONG() { return t("content.checks.mnogoTekstaNaSlayde"); }, get HIERARCHY() { return t("content.checks.zagolovokPochtiNeKrupnee"); },
  get NO_BRAND_COLOR() { return t("content.checks.netCvetovBrenda"); }, get PRODUCT_SLIDE_WITHOUT_PRODUCT() { return t("content.checks.slaydProTovarBez"); }, get CTA_WITHOUT_ADDRESS() { return t("content.checks.prizyvBezAdresaIli"); },
  get COUNTER_SEQUENCE() { return t("content.checks.sbitaNumeraciyaSlaydov"); }, get ACCENT_INCONSISTENT() { return t("content.checks.akcentnyeSlovaVyglyadyatPo"); },
};

/** Пояснения проверок по-русски: ядро проверок пишет их по-английски, Глебу они не нужны в таком виде. */
export function detailRu(code: string, detail: string, slide?: number): string {
  const num = detail.match(/\d+/u)?.[0];
  switch (code) {
    case "CAPTION_MISSING": return t("content.checks.podKaruselyuNetPodpisi");
    case "CAPTION_TOO_LONG": return t("content.checks.podpisDlinneeZnakov", { num: num ? t("content.checks.seychas", { num }) : "" });
    case "PLACEHOLDER_TEXT": return t("content.checks.vTeksteOstalasZaglushka");
    case "DISCOUNT_WITHOUT_SALE": return t("content.checks.upomyanutaSkidkaIliAkciya");
    case "FAKE_URGENCY": return t("content.checks.estUspeyteOstalosMalo");
    case "DUPLICATE_RECENT": return /close/u.test(detail) ? t("content.checks.pervyyZagolovokPohozhNa") : t("content.checks.pervyyZagolovokPovtoryaetNedavnyuyu");
    case "MEDICAL_PROMISE": return t("content.checks.obeschanieLechebnogoEffektaTak");
    case "PRICE_NOT_SUPPLIED": return t("content.checks.cenaNeUkazanaV", { detail: detail.match(/price (.+?) is/u)?.[1] ? ` ${detail.match(/price (.+?) is/u)![1]}` : "" });
    case "BRAND_FORBIDDEN": return detail.replace(/^contains a claim the brand forbids:/u, t("content.checks.estFrazaKotoruyuBrend"));
    case "LV_NO_DIACRITICS": return t("content.checks.latyshskiyTekstBezZnachkov");
    case "WRONG_LANGUAGE": return t("content.checks.yazykTekstaNeSovpadaet");
    case "MIXED_SCRIPT": return t("content.checks.vSloveSmeshanyRusskie");
    case "GENERIC_HOOK": return t("content.checks.zagolovokSlishkomShablonnyy");
    case "MISSING_CTA": return t("content.checks.naPoslednemSlaydeNet");
    case "HEADLINE_LONG": return t("content.checks.zagolovokDlinnovatDlyaSlayda");
    case "BODY_LONG": return t("content.checks.naSlaydeMnogoTeksta");
    case "CAPTION_STYLE": return t("content.checks.vPodpisiBolsheHeshtegov");
    default: return /[а-яё]/iu.test(detail) ? detail : slide ? t("content.checks.slayd", { slide }) : "";
  }
}

/** «2, 3, 4, 5» → «2–5». */
function slideRange(nums: number[]): string {
  const a = [...new Set(nums)].sort((x, y) => x - y), parts: string[] = [];
  for (let i = 0; i < a.length;) {
    let j = i; while (j + 1 < a.length && a[j + 1] === a[j]! + 1) j++;
    parts.push(j - i >= 2 ? `${a[i]}–${a[j]}` : a.slice(i, j + 1).join(", "));
    i = j + 1;
  }
  return parts.join(", ");
}

/** Price / discount / urgency wording is the person's own call in a hand-made version: warning, not a stop. */
const SOFT_FOR_HUMAN = new Set(["DISCOUNT_WITHOUT_SALE", "FAKE_URGENCY", "PRICE_NOT_SUPPLIED"]);
const LINT_BLOCKS = new Set(["TEXT_OVERFLOW"]);

export function assessVersion(o: {
  composition: CarouselComposition; caption: string; layers: SlideLayer[]; version: number; manual: boolean; brandColors: string[];
  brief: Parameters<typeof assessGpCarousel>[2];
}): PostQuality {
  const report = assessGpCarousel(o.composition, o.caption, o.brief);
  const issues: PostIssue[] = report.issues.map((i: QualityIssue) => ({
    code: i.code, slide: i.slide, detail: detailRu(i.code, i.detail, i.slide), label: ISSUE_LABEL[i.code] ?? i.code,
    severity: o.manual && SOFT_FOR_HUMAN.has(i.code) ? "warn" : i.severity,
  }));
  // owner rule: no Russian word on a Latvian / English slide or in its caption — a stop for hand-made versions too (the composer already redoes its own)
  const leak = languageLeak(o.composition.language, [o.caption, ...o.layers.flatMap((l) => l.layout.elements.filter((e) => e.kind === "text" && !e.hidden).map((e) => (e as { text: string }).text))]);
  if (leak) issues.push({ code: "LANG_LEAK", severity: "block", label: LANG_LEAK_LABEL, detail: leak });
  const lint = lintSlideLayouts(o.layers.map((l) => l.layout), { brandColors: o.brandColors, slides: o.composition.slides.map((s) => ({ role: s.role, strategy: s.visual.strategy })) });
  for (const l of lint) {
    if (issues.some((i) => i.code === l.rule && i.slide === l.slide)) continue;
    issues.push({ code: l.rule, slide: l.slide, severity: LINT_BLOCKS.has(l.rule) && l.severity === "error" ? "block" : "warn", label: LINT_LABEL[l.rule] ?? l.rule, detail: elementName(l.element, l.slide) });
  }
  for (const l of o.layers) if (l.overflow) issues.push({ code: "TEXT_CUT", slide: l.slide, severity: "warn", label: t("content.checks.tekstSokraschenPodMaket"), detail: l.note ?? "" });
  // «Повтор заголовков» приходит отдельной строкой на каждую пару слайдов: сводим в одну («слайды 2–5»).
  const repeats = report.issues.filter((i: QualityIssue) => i.code === "INTRA_REPEAT");
  if (repeats.length) {
    const nums = repeats.flatMap((i: QualityIssue) => (i.detail.match(/\d+/gu) ?? []).map(Number));
    const first = issues.findIndex((i) => i.code === "INTRA_REPEAT");
    const merged: PostIssue = { code: "INTRA_REPEAT", severity: "warn", label: t("content.checks.odinakovyeZagolovkiSlaydy", { nums: slideRange(nums) }), detail: "" };
    const rest = issues.filter((i) => i.code !== "INTRA_REPEAT");
    rest.splice(Math.min(first, rest.length), 0, merged);
    issues.length = 0; issues.push(...rest);
  }
  const blocks = issues.filter((i) => i.severity === "block"), warns = issues.filter((i) => i.severity === "warn");
  return { pass: blocks.length === 0, blocks, warns, version: o.version, at: new Date().toISOString() };
}

/** Approval-card lines (`ApprovalCheck` = label + ok). Blocks first, then up to 6 warnings. */
export function qualityChecks(q: PostQuality | null | undefined): { label: string; ok: boolean }[] {
  if (!q) return [{ label: t("content.checks.proverkaKachestvaKaruseliEsche"), ok: false }];
  const line = (i: PostIssue, mark: string) => ({ label: t("content.checks.t", { mark, label: i.label, slide: i.slide ? t("content.checks.slayd2", { slide: i.slide }) : "" }), ok: false });
  const out = [...q.blocks.map((i) => line(i, t("content.checks.stop"))), ...q.warns.slice(0, 6).map((i) => line(i, ""))];
  return out.length ? out : [{ label: t("content.checks.proverkiKachestvaKaruseliProydeny"), ok: true }];
}
