/**
 * Default calculation rules of HomeStory estimates. Every number has its source:
 *  - the sheet «Tāme» (Tame.xlsx): PVN 21/121 (P4), 15 hooks per metre of cornice (P3, `=D*15`), hook 0.06 € (I31), hook cost
 *    0.02 € (F86), tape = fabric metres + 0.1 (`=H+0.1`, 463 lines of ~300 estimates);
 *  - the real estimates (dump/*.tsv, counted in office/smety/E-build.md): tulle fabric `=W*2+0.2…0.3`, work `=(H*2)+(M*2)` × 3–3.2 €;
 *    dense / blackout fabric `=W*1.5+0.3`, work `=(H*4)+(M*3)` × 3.5–3.7 €; roman work `=W*H` × 27.5–30 €/m²; tape 1:2 2.5 €/m;
 *    montage of curtains `=rail metres*16`;
 *  - the owner: blinds montage 30 € fixed, minimum 25 €; delivery Riga district 20 €, Mārupe / Pierīga / Jūrmala / Ikšķile 30 €,
 *    other towns by hand; hooks 0.06 € fixed.
 * The analysts' final rules (office/smety/B-rules.json, D-rules.json) are merged over these by `mergeRules` (DB row `estimate_rules`).
 */
import type { EstimateRules } from "./types";

export const DEFAULT_RULES: EstimateRules = {
  version: "sheet-2026-12-08",
  vatRate: 21,
  kinds: {
    tulle: { fold: 2, allowance: 0.18, workHeight: 2, workMeters: 2, workPrice: 300, workCost: 150, tape: true, hooks: true },
    curtain: { fold: 2, allowance: 0.25, workHeight: 4, workMeters: 3, workPrice: 350, workCost: 175, tape: true, hooks: true },
    blackout: { fold: 1.5, allowance: 0.25, workHeight: 4, workMeters: 3, workPrice: 350, workCost: 175, tape: true, hooks: true },
    roman: { fold: 1, allowance: 0, romanAdd: 0.35, workHeight: 0, workMeters: 0, workPrice: 3000, workCost: 1400, tape: false, hooks: false },
    other: { fold: 1, allowance: 0, workHeight: 0, workMeters: 0, workPrice: 0, workCost: 0, tape: false, hooks: false },
  },
  tapeExtra: 0.1,
  fabricRound: 0.1,
  tapeName: "1:2",
  tapePrice: 250,
  tapeCost: 90,
  hooksPerMeter: 15,
  hookPrice: 6,
  hookCost: 2,
  hooksRound: "none",
  montage: { perMeter: 1600, base: 0, blinds: 3000, blindsMin: 2500 },
  delivery: [
    { key: "riga", label: "Rīgas rajons", price: 2000, places: ["Rīga", "Riga", "Rīgā", "Рига", "Риге"] },
    { key: "near", label: "Mārupe, Pierīga, Jūrmala, Ikšķile", price: 3000, places: ["Mārup", "Марупе", "Piņķ", "Пиньк", "Pierīg", "Пиериг", "Jūrmal", "Юрмал", "Ikšķil", "Икшкил"] },
    { key: "manual", label: "Cita pilsēta", price: null, places: [] },
  ],
  paymentLabels: ["Priekšapmaksa", "Kārtējais maksājums", "Norēķinu datums"],
  tkalnsMarkup: 2.42,
};

type Partial2<T> = { [K in keyof T]?: T[K] extends Record<string, unknown> ? Partial2<T[K]> : T[K] };

/** Rules from the DB / analysts over the defaults (deep for `kinds` and `montage`; arrays replace). Unknown keys are ignored. */
export function mergeRules(over: Partial2<EstimateRules> | null | undefined, base: EstimateRules = DEFAULT_RULES): EstimateRules {
  if (!over || typeof over !== "object") return base;
  const kinds = { ...base.kinds };
  for (const k of Object.keys(kinds) as (keyof EstimateRules["kinds"])[]) {
    const o = over.kinds?.[k];
    if (o && typeof o === "object") kinds[k] = { ...kinds[k], ...(o as object) };
  }
  const pick = <K extends keyof EstimateRules>(k: K): EstimateRules[K] => (over[k] !== undefined && typeof over[k] === typeof base[k] ? (over[k] as EstimateRules[K]) : base[k]);
  return {
    version: pick("version"), vatRate: pick("vatRate"), kinds,
    tapeExtra: pick("tapeExtra"), fabricRound: pick("fabricRound"), tapeName: pick("tapeName"), tapePrice: pick("tapePrice"), tapeCost: pick("tapeCost"),
    hooksPerMeter: pick("hooksPerMeter"), hookPrice: pick("hookPrice"), hookCost: pick("hookCost"),
    hooksRound: over.hooksRound === "ceil" || over.hooksRound === "none" ? over.hooksRound : base.hooksRound,
    montage: { ...base.montage, ...(over.montage ?? {}) },
    delivery: Array.isArray(over.delivery) && over.delivery.length ? (over.delivery as EstimateRules["delivery"]) : base.delivery,
    tkalnsMarkup: pick("tkalnsMarkup"),
    ...(over.smart && typeof over.smart === "object" ? { smart: over.smart as EstimateRules["smart"] } : base.smart ? { smart: base.smart } : {}),
    paymentLabels: Array.isArray(over.paymentLabels) && over.paymentLabels.length ? (over.paymentLabels as string[]) : base.paymentLabels,
  };
}

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

/** Delivery zone for a place name («Юрмала», «Jurmala», «Mārupe»…); null = unknown (manual). */
export function zoneForPlace(place: string, rules: EstimateRules = DEFAULT_RULES): string | null {
  const p = fold(place);
  if (!p) return null;
  // The longest matching name wins: «Pierīga» contains «rīga» but is the near zone.
  let best: { key: string; len: number } | null = null;
  for (const z of rules.delivery) for (const x of z.places) {
    const f = fold(x);
    if (f && (p === f || p.includes(f)) && (!best || f.length > best.len)) best = { key: z.key, len: f.length };
  }
  return best?.key ?? null;
}
