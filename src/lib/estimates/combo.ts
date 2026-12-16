/**
 * «Комбинированная штора» said in words (owner 16.12, смета №439): the main fabric on top, a band of another fabric at the bottom
 * («низ из бархата / из MV», «подгиб из Magic Velvet», «до 2,10 основная, остальное бархат»), a decorative tape («с бахромой», «с
 * декоративной лентой», «bārkstis») and lining («на подкладке Odere»). Both parse paths (the model and the simple parser) go through
 * `applyComboFacts`: what the text states is put on the ONE main curtain block (a separate velvet block made of the bottom fabric is
 * folded into it; lining / tape extras move onto the curtain). A number the text does not state is never kept — the fill asks.
 * Pure: browser and server.
 */
import type { EstimateParseOutput } from "./parse";

type Pos = EstimateParseOutput["positions"][number];
type Block = Pos["blocks"][number];

const NUM = String.raw`(\d+(?:[.,]\d+)?)\s*(см|cm|м|m)?(?!\p{L})`;
/** «2,10» → 2.1, «210» / «210 см» → 2.1, «60 см» → 0.6. */
const metres = (v: string, unit?: string) => { const n = Number(v.replace(",", ".")); return unit && /^(?:см|cm)$/iu.test(unit) ? n / 100 : !unit && n >= 10 ? n / 100 : n; };
const r3 = (x: number) => Math.round(x * 1000) / 1000;

/** The bottom fabric as said: «Magic Velvet 2213», «MV 2213», «MV»; plain «бархат» / «samts» names no fabric (asked). */
const BOTTOM_FABRIC = /(magic\s*velvet(?:\s*\d{3,5})?|(?<!\p{L})mv\s*\d{0,5}(?!\p{L})|бархат\p{L}*|samt\p{L}*|velvet)/iu;
const fabricName = (m: string) => (/бархат|samt|^velvet/iu.test(m) ? "" : m.replace(/\s+/g, " ").trim().replace(/^mv/iu, "MV").replace(/^magic\s*velvet/iu, "Magic Velvet"));
const isVelvetName = (s: string) => /(?:^|\s)(?:mv|magic\s*velvet|бархат|samt|velvet)/iu.test(s.trim());

export type ComboSaid = { fabric: string | null; join: number | null; band: number | null; trim: { name: string; priceEur: number | null } | null; lining: string | true | null };

/** What the text says about a combined curtain; `fabric` null = no bottom of another fabric said. */
export function comboOf(text: string): ComboSaid {
  const t = text.replace(/\s+/g, " ");
  const R = (src: string) => new RegExp(src, "iu");
  // the bottom of another fabric: «низ из бархата», «низ — MV 2213», «подгиб из Magic Velvet», «остальное бархат», «apakša no samta»
  const bm = R(String.raw`(?:низ\p{L}*|подгиб\p{L}*|остальн\p{L}*|снизу|apakš\p{L}*)\s*(?:[—:–-]\s*)?(?:${NUM}\s*)?(?:(?:из|no|—|-)\s+)?(?:\p{L}+\s+){0,2}?${BOTTOM_FABRIC.source}`).exec(t)
    ?? R(String.raw`${BOTTOM_FABRIC.source}\s+(?:внизу|снизу|на\s+низ\p{L}*|по\s+низу|apakšā)`).exec(t);
  // «остальное бархат Magic Velvet 2213»: the generic word followed by the fabric's name — the name
  const named = bm ? /(magic\s*velvet(?:\s*\d{3,5})?|(?<!\p{L})mv\s*\d{0,5}(?!\p{L}))/iu.exec(t.slice(bm.index ?? 0, (bm.index ?? 0) + bm[0].length + 30)) : null;
  const fabric = bm ? fabricName(named?.[1] ?? bm[bm.length - 1] ?? "") : null;
  // the join: «до 2,10 основная», «основная (ткань) до 2.10», «стык на 2,10», «līdz 2,10»
  const jm = R(String.raw`до\s+${NUM}\s*(?:[—:–-]\s*)?основн`).exec(t) ?? R(String.raw`основн\p{L}*\s+(?:ткан\p{L}*\s+)?(?:\p{L}+\s+)?до\s+${NUM}`).exec(t)
    ?? R(String.raw`стык\p{L}*\s+(?:на\s+)?(?:высот\p{L}*\s+)?${NUM}`).exec(t) ?? R(String.raw`līdz\s+${NUM}\s*(?:galven|pamat)`).exec(t);
  const join = jm ? r3(metres(jm[1], jm[2])) : null;
  // the band height: «низ 60 см из бархата», «низ из бархата 60 см», «полоса 0,6»
  const nm = R(String.raw`(?:низ\p{L}*|полос\p{L}*|apakš\p{L}*)\s*(?:[—:–-]\s*)?${NUM}`).exec(t) ?? (bm ? R(String.raw`^\s*${NUM}`).exec(t.slice((bm.index ?? 0) + bm[0].length)) : null);
  const band0 = nm ? r3(metres(nm[1], nm[2])) : null;
  const band = band0 !== null && band0 > 0 && band0 < 2 ? band0 : null;
  // the decorative tape: «с бахромой», «декоративная лента», «кисточки», «bārkstis», «dekoratīvā lente»
  const tm = R(String.raw`(бахром\p{L}*|кисточ\p{L}*|декоратив\p{L}*\s+лент\p{L}*|dekoratīv\p{L}*\s+lent\p{L}*|bārkst\p{L}*)`).exec(t);
  let trim: ComboSaid["trim"] = null;
  if (tm) {
    const clause = t.slice(tm.index ?? 0).split(/[;\n]|\.(?!\d)/)[0];
    const price = /(\d+(?:[.,]\d+)?)\s*(?:евро|eur\p{L}*|€)/iu.exec(clause);
    const code = /^\s*((?:[A-Z][\p{L}\d-]*|\d{3,}[\p{L}\d-]*)(?:\s+(?:[A-Z][\p{L}\d-]*|\d[\p{L}\d-]*))*)/u.exec(clause.slice(tm[0].length))?.[1] ?? "";
    trim = { name: code.trim().slice(0, 120), priceEur: price ? Number(price[1].replace(",", ".")) : null };
  }
  // lining: «на подкладке Odere BO», «подкладка Odere», «с подкладкой», «ar oderi»
  const lm = /(?:подклад\p{L}*|oder\p{L}*)(?:\s+(odere(?:\s+(?!(?:и|с|на|в)\s)[A-Za-z\d]+)?))?/iu.exec(t);
  const lining: ComboSaid["lining"] = lm ? (lm[1] ? lm[1].replace(/^odere/iu, "Odere") : /odere\s+[A-Za-z\d]+/u.test(lm[0]) ? lm[0].replace(/^odere/iu, "Odere") : true) : null;
  return { fabric, join: join !== null && join > 0.3 && join < 10 ? join : null, band, trim, lining };
}

const LINING_EXTRA = /подклад|oder/iu;
const TRIM_EXTRA = /бахром|кисточ|декоратив\p{L}*\s+лент|dekoratīv\p{L}*\s+lent|bārkst/iu;

/** The facts of a combined curtain put on the main curtain block of every position the text is about (see the module comment). */
export function applyComboFacts(text: string, out: EstimateParseOutput): EstimateParseOutput {
  const said = comboOf(text);
  const nums = [...text.matchAll(/\d+(?:[.,]\d+)?/g)].map((m) => Number(m[0].replace(",", "."))).flatMap((v) => [v, v / 100]);
  const stated = (v: number | null | undefined) => v != null && nums.some((n) => Math.abs(n - v) < 0.006);
  const o = structuredClone(out);
  for (const p of o.positions) {
    const curtains = p.blocks.filter((b) => b.kind !== "roman" && b.kind !== "tulle");
    if (!curtains.length) continue;
    // the model's own numbers must be in the text
    for (const b of p.blocks) if (b.bottom) { if (!stated(b.bottom.joinM)) b.bottom.joinM = null; if (!stated(b.bottom.bandM)) b.bottom.bandM = null; if (b.bottom.priceEur != null && !stated(b.bottom.priceEur)) b.bottom.priceEur = null; }
    const combo = said.fabric !== null || said.join !== null || curtains.some((b) => b.bottom);
    let main: Block | undefined = curtains.find((b) => b.bottom) ?? curtains.find((b) => !isVelvetName(b.fabric)) ?? curtains[0];
    if (combo) {
      // a velvet block made of the bottom fabric is the bottom, not a curtain of its own
      const velvet = curtains.find((b) => b !== main && isVelvetName(b.fabric));
      if (velvet) p.blocks.splice(p.blocks.indexOf(velvet), 1);
      const bottom = main.bottom ?? { fabric: "", joinM: null, bandM: null, priceEur: null };
      if (!bottom.fabric.trim()) bottom.fabric = said.fabric || velvet?.fabric.trim() || "";
      bottom.joinM ??= said.join;
      bottom.bandM ??= said.band;
      if (bottom.priceEur == null && velvet?.priceEur != null) bottom.priceEur = velvet.priceEur;
      main.bottom = bottom;
    }
    main = main as Block;
    if (said.trim && !main.trim) main.trim = said.trim;
    else if (said.trim && main.trim) { main.trim.name ||= said.trim.name; main.trim.priceEur ??= said.trim.priceEur; }
    if (said.lining && (main.lining === undefined || main.lining === null || main.lining === true)) main.lining = said.lining;
    // lining / decorative tape said as extra lines belong to the curtain
    p.extras = p.extras.filter((e) => {
      const s = `${e.name} ${e.variant}`;
      if (LINING_EXTRA.test(s)) {
        const src = /odere/iu.test(e.variant) ? e.variant.trim() : e.name.trim();
        if (!main!.lining || main!.lining === true) main!.lining = /^odere\s+\S/iu.test(src) ? src.replace(/^odere/iu, "Odere").slice(0, 120) : main!.lining || true;
        return false;
      }
      if (TRIM_EXTRA.test(s)) { main!.trim ??= { name: e.variant.trim().slice(0, 120), priceEur: e.priceEur }; if (main!.trim.priceEur == null) main!.trim.priceEur = e.priceEur; return false; }
      return true;
    });
    if (main.bottom) p.unread = (p.unread ?? []).filter((u) => !/бархат|mv|velvet|низ|стык|основн/iu.test(u));
  }
  return o;
}
