/**
 * What the description SAYS, read by code (owner 15.12: «главное основные косяки почини так, чтобы они не повторялись»). Both
 * paths use it — the simple parser builds from it, and the model's answer is checked against it (`enforceSaid`): a fact the text
 * states wins over the model's answer, a remark the model invented never reaches the document.
 *
 * Root fixes of смета №435 («предположительная длина карзина 8 метров, черный KS, с веревками. лента волна. ткань - будет 39 евро за
 * метр. сборка 1 к 2. высота - 2.80») and of the sketch texts («окно 1 ширина 3.0 пара полотен (разрезать пополам); окно 2 1.33
 * одно полотно», «портьеры MV пара, по 0.715 с каждой стороны»):
 *  - the cornice length IS the window width (owner) both ways when one is missing; «предположительно / около» does not block;
 *  - any height phrasing («высота - 2.80», «h 2.8», «augstums 2,8») is the opening height;
 *  - a fabric price per metre without a fabric name still makes a fully priced curtain (one question: the fabric's name);
 *  - colour words RU / LV / EN and Cyrillic profile names (кс → KS, дс → DS, цкс → CKS) pick the catalog variant of the cornice;
 *  - «с верёвками» → the cord with runners; «лента волна» → the wave tape (label «Wave», priced as the default tape, asked);
 *  - «пара / разрезать пополам» → a pair, «одно полотно» → one panel; panel widths «по 0.715 с каждой стороны» are not the window;
 *  - «unread» keeps only real facts (sizes, fabrics, prices, colours, seams…), never request phrases («посчитать шторы…»);
 *  - notes keep the person's own text only.
 * Pure: no DB, no AI.
 */
import type { EstimateParseOutput } from "./parse";

type Pos = EstimateParseOutput["positions"][number];

const N = String.raw`(\d+(?:[.,]\d+)?)`;
const UNIT = String.raw`(см|cm|мм|mm|метр\p{L}*|м|m)?(?!\p{L})`;
const SEP = String.raw`\s*(?:[—:=–-]\s*)?`;
const ABOUT = String.raw`(?:(?:около|примерно|приблизительно|предположительно|ориентировочно|ap\.?|apmēram|~|≈)\s*)?`;

/** A size as metres: «280 см» → 2.8, «2,8 м» → 2.8, «8 метров» → 8, «280» (no unit, ≥ 20) → 2.8 (centimetres). */
export function metres(v: string, unit?: string): number {
  const n = Number(v.replace(",", "."));
  if (unit && /^(?:см|cm)$/iu.test(unit)) return n / 100;
  if (unit && /^(?:мм|mm)$/iu.test(unit)) return n / 1000;
  if (unit) return n;
  return n >= 20 ? n / 100 : n;
}
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const okSize = (x: number) => Number.isFinite(x) && x > 0.1 && x <= 30;

// ------------------------------------------------------------------ sizes

/** Every opening height said («высота - 2.80», «высота 1.8м», «h 2.8», «augstums 2,8», «1.7 высотой»), in text order. */
export function heightsOf(text: string): number[] {
  const out: { at: number; v: number }[] = [];
  const res = [
    new RegExp(String.raw`(?<!\p{L})(?:высот\p{L}*|augstum\p{L}*|height|h)(?!\p{L})(?:\s+(?:окна|loga|готов\p{L}*|шторы|штор|изделия))?${SEP}${ABOUT}${N}\s*${UNIT}`, "giu"),
    new RegExp(String.raw`(?<![\d.,])${N}\s*${UNIT}\s*(?:высотой|в\s+высоту|augstumā)`, "giu"),
  ];
  for (const re of res) for (const m of text.matchAll(re)) {
    // «по высоте» is the cut, not a size
    if (/по\s+$/iu.test(text.slice(Math.max(0, (m.index ?? 0) - 3), m.index))) continue;
    const v = r3(metres(m[1], m[2]));
    if (okSize(v) && v <= 6) out.push({ at: m.index ?? 0, v });
  }
  return out.sort((a, b) => a.at - b.at).map((x) => x.v);
}

const FABRIC_CTX = /(?:тюл|вуал|ткан|рулон|полотн|плотн|портьер|бархат|audum|rull|fabric)\p{L}*/iu;

/** Every window width said in words («ширина 3.0», «ширина окна 2.4», «platums 2,4», «окно 2 1.33»); a fabric width is not one. */
export function widthsOf(text: string): number[] {
  const out: { at: number; v: number }[] = [];
  const re = new RegExp(String.raw`(?<!\p{L})(?:ширин\p{L}*|platum\p{L}*|width|w)(?!\p{L})(\s+(?:окна|loga|ткани|рулона|полотна|auduma|rulla))?${SEP}${ABOUT}${N}\s*${UNIT}`, "giu");
  for (const m of text.matchAll(re)) {
    if (m[1] && !/окна|loga/iu.test(m[1])) continue;
    // the clause before («Тюль шириной 330 см», «ткань шириной 2.8») — a fabric width
    const clause = text.slice(0, m.index).split(/[,.;\n]/).pop() ?? "";
    if (FABRIC_CTX.test(clause) && !/окн|log/iu.test(clause)) continue;
    const v = r3(metres(m[2], m[3]));
    if (okSize(v)) out.push({ at: m.index ?? 0, v });
  }
  return out.sort((a, b) => a.at - b.at).map((x) => x.v);
}

const CORNICE_WORD = String.raw`(?:карниз|карзин|карнис|karnīz|karniz|sliede|sliedes|шин[аыуе]|рельс)\p{L}*`;
/** The cornice length said («длина карниза 8 метров», «предположительная длина карзина 8 метров», «карниз 2.6», «sliede 3 m»). */
export function corniceOf(text: string): number | null {
  const res = [
    new RegExp(String.raw`(?<!\p{L})(?:длин\p{L}*|garum\p{L}*)(?:\s+\p{L}+)?\s+${CORNICE_WORD}${SEP}${ABOUT}${N}\s*${UNIT}`, "iu"),
    new RegExp(String.raw`(?<!\p{L})${CORNICE_WORD}(?:\s+(?!(?:на|по|для|и|с)\s)[\p{L}-]+){0,2}?${SEP}(?:длин\p{L}*${SEP})?${ABOUT}${N}\s*${UNIT}(?!\s*(?:ряд|шт|gab|кроншт|rind))`, "iu"),
  ];
  for (const re of res) {
    const m = re.exec(text);
    if (!m) continue;
    const v = r3(metres(m[1], m[2]));
    if (okSize(v)) return v;
  }
  return null;
}

/** The gathering ratio said: «1:2», «1 к 2», «сборка 2.5» (to one decimal place). */
export function ratioOf(text: string): number | null {
  const m = /(?<![\d.,])1\s*(?::|\s+к\s+|\s+k\s+|\/)\s*(\d(?:[.,]\d+)?)(?![\d])/iu.exec(text) ?? /сборк\p{L}*\s*(?:[—:–-]\s*)?(?:в\s+)?(\d(?:[.,]\d+)?)(?![\d.,:])/iu.exec(text);
  if (!m) return null;
  const v = Number(m[1].replace(",", "."));
  return v >= 1 && v <= 4 ? v : null;
}

/** A fabric price per metre said: «ткань - будет 39 евро за метр», «цена за метр ткани 18 евро», «39 €/м ткань», «audums 20 EUR/m». */
export function fabricPriceOf(text: string): number | null {
  const EUR = String.raw`(?:евро|eur\p{L}*|€)`;
  const GAP = String.raw`(?:(?!лент|lent|работ|шить|пошив|пришив|монтаж|карниз|достав)[^.;\n\d]){0,30}?`;
  const res = [
    new RegExp(String.raw`(?<!\p{L})(?:ткан\p{L}*|audum\p{L}*|fabric)${GAP}${N}\s*${EUR}`, "iu"),
    new RegExp(String.raw`цен\p{L}*\s+(?:за\s+(?:метр|м|пог\p{L}*\s*м\p{L}*)\s+)?ткан\p{L}*${SEP}${N}`, "iu"),
    new RegExp(String.raw`${N}\s*${EUR}\s*(?:\/|за|par)\s*(?:метр|м|m)\p{L}*\s+(?:ткан|audum)\p{L}*`, "iu"),
  ];
  for (const re of res) {
    const m = re.exec(text);
    if (m) { const v = Number(m[1].replace(",", ".")); if (v > 0 && v < 1000) return v; }
  }
  return null;
}

// ------------------------------------------------------------------ cornice profile, colour, cord, tape

export type Colour = "melns" | "balts" | "pelēks" | "zelts";
const COLOURS: [Colour, RegExp][] = [
  ["melns", /(?<!\p{L})(?:ч[её]рн\p{L}*|melns|melna|melnā|melnu|melnas|melni|black)(?!\p{L})/iu],
  ["balts", /(?<!\p{L})(?:бел(?:ый|ая|ое|ого|ую|ые|ом|ых|ым)|balts|balta|baltā|baltu|baltas|balti|white)(?!\p{L})/iu],
  ["pelēks", /(?<!\p{L})(?:сер(?:ый|ая|ое|ого|ую|ые|ом|ых|ым)|pelēk\p{L}*|pelek\p{L}*|grey|gray)(?!\p{L})/iu],
  ["zelts", /(?<!\p{L})(?:золот\p{L}*|zelt\p{L}*|gold\p{L}*)(?!\p{L})/iu],
];
/** The colour a text names (RU / LV / EN), as the Latvian word of the catalog variants. */
export function colourOf(text: string): Colour | null {
  let best: { c: Colour; at: number } | null = null;
  for (const [c, re] of COLOURS) { const m = re.exec(text); if (m && (!best || m.index < best.at)) best = { c, at: m.index }; }
  return best?.c ?? null;
}

/** Cornice profile names said, Cyrillic or Latin: кс / KS → KS, дс → DS, цкс → CKS, крс → CRS (with its size), Cabin, Alex, U. */
const PROFILE = /(?<![\p{L}\d])(цкс|cks|кс|ks|дс|ds|крс|crs|кабин\p{L}*|cabin|алекс\p{L}*|alex|u[\s-]*профил\p{L}*|u[\s-]*profil\p{L}*)(?![\p{L}])(?:\s*(\d{2})(?!\d))?/iu;
const PROFILE_NAME: [RegExp, string][] = [[/^(?:цкс|cks)$/iu, "CKS"], [/^(?:кс|ks)$/iu, "KS"], [/^(?:дс|ds)$/iu, "DS"], [/^(?:крс|crs)$/iu, "CRS"], [/^(?:кабин|cabin)/iu, "Cabin"], [/^(?:алекс|alex)/iu, "Alex"], [/^u/iu, "U"]];
export function profileNameOf(text: string): string | null {
  const m = PROFILE.exec(text);
  if (!m) return null;
  const name = PROFILE_NAME.find(([re]) => re.test(m[1]))?.[1] ?? null;
  return name && name === "CRS" && m[2] ? `CRS ${m[2]}` : name;
}

/**
 * The cornice said in the text: profile + colour as one catalog phrase («KS melns»), from the clauses that speak of the cornice (a
 * clause with a cornice word or a profile name, and a short neighbour clause that is only a colour: «карниз KS, чёрный»). Several
 * different cornices said → null (each position keeps its own). A colour without a profile → KS of that colour (the standard rail).
 */
export function cornicePhraseOf(text: string): { phrase: string; profile: string | null; colour: Colour | null } | null {
  const clauses = text.split(/[,.;\n()]+|\s+и\s+/u).map((s) => s.trim()).filter(Boolean);
  const isCornice = (s: string) => new RegExp(String.raw`(?<!\p{L})${CORNICE_WORD}`, "iu").test(s) || !!profileNameOf(s);
  const found: { profile: string | null; colour: Colour | null }[] = [];
  clauses.forEach((c, i) => {
    if (!isCornice(c)) return;
    const profile = profileNameOf(c);
    let colour = colourOf(c);
    for (const j of [i + 1, i - 1]) {
      const n = clauses[j];
      if (!colour && n && !isCornice(n) && n.split(/\s+/).length <= 2) colour = colourOf(n);
    }
    if (profile || colour) found.push({ profile, colour });
  });
  if (!found.length) return null;
  const merged = found.reduce((a, f) => ({ profile: a.profile ?? f.profile, colour: a.colour ?? f.colour }), { profile: null as string | null, colour: null as Colour | null });
  // two different cornices said: no single answer
  const profiles = new Set(found.map((f) => f.profile).filter(Boolean)), colours = new Set(found.map((f) => f.colour).filter(Boolean));
  if (profiles.size > 1 || colours.size > 1) return null;
  const phrase = [merged.profile ?? "KS", merged.colour ?? ""].filter(Boolean).join(" ");
  return { phrase, ...merged };
}

/** «с верёвками», «со шнуром», «aukla», «ar slīdposmiem», «с бегунками» → the cord with runners «Aukla, ar slīdposmiem». */
export const runnersOf = (text: string) => /(?<!\p{L})(?:в[её]р[её]в\p{L}*|шнур\p{L}*|бегунк\p{L}*|aukl\p{L}*|slīdposm\p{L}*|slidposm\p{L}*|cord\p{L}*)/iu.test(text);

/** «лента волна», «волновая лента», «wave», «вейв», «viļņu lenta» → the wave tape (not in the catalog). */
export const waveTapeOf = (text: string) => /(?<!\p{L})(?:лент\p{L}*\s+(?:[«"']\s*)?волн\p{L}*|волн\p{L}*\s+лент\p{L}*|wave|вейв\p{L}*|viļņ\p{L}*\s+lent\p{L}*|lent\p{L}*\s+(?:wave|viļņ\p{L}*))/iu.test(text);
/** The label of the wave tape on the «Lenta» line (the sheet's spelling). */
export const WAVE_TAPE = "Wave";

/** Panels said in a stretch of text: «пара», «разрезать пополам», «два полотна» → 2; «одно полотно», «одна штора» → 1. */
export function panelsOf(text: string): 1 | 2 | null {
  if (/(?<!\p{L})(?:одн[оа]\s+полотн\p{L}*|одним\s+полотном|1\s+полотн\p{L}*|одн[ауо]\s+штор\p{L}*|в\s+одну\s+сторону|viens\s+(?:audums|aizkars)|vienā\s+pusē|single\s+panel|one\s+panel)/iu.test(text)) return 1;
  if (/(?<!\p{L})(?:пар[аыу]|парой|пополам|два\s+полотн\p{L}*|2\s+полотн\p{L}*|дв[ае]\s+штор\p{L}*|на\s+две\s+стороны|pāris|pāri|divi\s+(?:audumi|aizkari)|pair|two\s+panels)(?!\p{L})/iu.test(text)) return 2;
  return null;
}

/**
 * Panel widths given per side («по 0.715 с каждой стороны», «0,7 на сторону», «katrā pusē 0.7»): informational — the curtains span
 * the window (owner №437) unless the text says they do not («не на всё окно», «только по бокам», «декоративные боковые»).
 */
export function sidePanelOf(text: string): { width: number; spans: boolean } | null {
  const m = new RegExp(String.raw`(?:по\s+)?${N}\s*${UNIT}\s*(?:с\s+каждой\s+стороны|на\s+(?:каждую\s+)?сторону|с\s+обеих\s+сторон|katrā\s+pusē|uz\s+katru\s+pusi|per\s+side|each\s+side|on\s+each\s+side)`, "iu").exec(text);
  if (!m) return null;
  const width = r3(metres(m[1], m[2]));
  const spans = !/не\s+на\s+вс[её]\s+окно|не\s+закрыва\p{L}*|не\s+сдвига\p{L}*|только\s+по\s+бокам|декоративн\p{L}*\s+боков\p{L}*|nesedz\p{L}*|tikai\s+sānos|static\s+side|do\s+not\s+span/iu.test(text);
  return okSize(width) ? { width, spans } : null;
}

/** A window measured in the text: «окно 1 ширина 3.0 …», «окно 2 1.33 …», «окно 3.79 × 2.79»; each with the panels said there. */
export type WindowSaid = { index: number | null; width: number; height: number | null; panels: 1 | 2 | null; said: string };
export function windowsOf(text: string): WindowSaid[] {
  const parts = text.split(/(?=(?<!\p{L})(?:окн[оа]|logs)(?!\p{L}))/iu);
  const out: WindowSaid[] = [];
  for (const part of parts) {
    const seg = part.split(/[;\n]/)[0];
    const size = /^(?:окн[оа]|logs)\s*(?:№\s*)?(?:(\d+)(?![.,]\d)\s*)?[,:—–-]?\s*(\d+(?:[.,]\d+)?)\s*(см|cm|м|m)?\s*(?:[x×х*]|на)\s*(\d+(?:[.,]\d+)?)\s*(см|cm|м|m)?/iu.exec(seg);
    const one = size ? null : new RegExp(String.raw`^(?:окн[оа]|logs)\s*(?:№\s*)?(?:(\d+)(?![.,]\d)\s*)?[,:—–-]?\s*(?:(?:ширин\p{L}*|platum\p{L}*)${SEP})?${N}\s*${UNIT}`, "iu").exec(seg);
    if (!size && !one) continue;
    const width = size ? r3(metres(size[2], size[3] ?? size[5])) : r3(metres(one![2], one![3]));
    const height = size ? r3(metres(size[4], size[5] ?? size[3])) : null;
    // «окно 2» alone with no size after it is not a measurement
    if (!size && one && !/[.,]/.test(one[2]) && !one[3] && !/ширин|platum/iu.test(seg) && one[1] === undefined) continue;
    if (!okSize(width)) continue;
    out.push({ index: (size ?? one)![1] ? Number((size ?? one)![1]) : null, width, height: height && okSize(height) ? height : null, panels: panelsOf(seg), said: seg.trim() });
  }
  return out;
}

// ------------------------------------------------------------------ guards: unread facts and notes

const REQUEST = /^(?:по|до|рас|пере)?(?:счита|счита|сделат|сделай|нужн|надо|хочу|прошу|просьба|уточни|подготов|состав|aprēķin|sarēķin|sagatavo|calculate|please|make)/iu;
const FACT_WORDS = /ткан|audum|fabric|цвет|colou?r|krās|шов|шв[аыо]|šuv|подгиб|apmal|ширин|platum|высот|augstum|длин|garum|цен|cena|price|сборк|лент|lent|ч[её]рн|бел(?:ый|ая|ое)|сер(?:ый|ая|ое)|melns|balts|pelēk|black|white|grey|gray|подклад|oder|lining|рулон|rull|крой|поворач|перевора/iu;
/** A real fact of the order (a size, a fabric, a price, a colour, seams…) — not a request phrase («посчитать шторы, карниз, монтаж»). */
export function isRealFact(s: string): boolean {
  const t = s.trim();
  if (!t) return false;
  if (/\d/.test(t)) return true;
  if (REQUEST.test(t)) return false;
  return FACT_WORDS.test(t);
}

const stems = (s: string) => (s.toLowerCase().normalize("NFC").match(/[\p{L}\d]+/gu) ?? []).filter((w) => w.length >= 3 || /\d/.test(w)).map((w) => w.slice(0, 5));
/**
 * Only the person's own words stay in a note: a sentence of the model whose words are mostly not in the description («Ширина окна
 * не указана, взята по карнизу», «Название ткани не названо») is the model's remark — dropped. Sentences quoted from the text stay.
 */
export function ownText(note: string, source: string): string {
  if (!note.trim()) return "";
  const src = new Set(stems(source));
  const sentences = note.split(/(?<=[.!?;])\s+|\n+|\s+·\s+/u).map((s) => s.trim()).filter(Boolean);
  const kept = sentences.filter((s) => { const w = stems(s); return w.length > 0 && w.filter((x) => src.has(x)).length / w.length >= 0.75; });
  return kept.join(" ").trim();
}

// ------------------------------------------------------------------ the check of a parse result against the text

const isCurtainBlock = (b: Pos["blocks"][number]) => b.kind !== "roman";
const TAPE_EXTRA = /(?<!\p{L})(?:лент\p{L}*|lent[aeiu]s?|tape|wave|волн\p{L}*)(?!\p{L})/iu;
const RUNNER_EXTRA = /в[её]р[её]в|шнур|бегунк|aukl|slīdposm|cord/iu;
const CORNICE_EXTRA = new RegExp(String.raw`(?<!\p{L})(?:${CORNICE_WORD}|кронштейн\p{L}*|kronšt\p{L}*)`, "iu");

/**
 * The parse result (the model's answer or the simple parser's) checked against the text — every fact the text states is put in its
 * field, in code, whatever the model answered. Idempotent.
 */
export function enforceSaid(text: string, out: EstimateParseOutput): EstimateParseOutput {
  const o = structuredClone(out);
  const heights = [...new Set(heightsOf(text))];
  const widths = widthsOf(text);
  const cornice = corniceOf(text);
  const ratio = ratioOf(text);
  const price = fabricPriceOf(text);
  const phrase = cornicePhraseOf(text);
  const runners = runnersOf(text);
  const wave = waveTapeOf(text);
  const side = sidePanelOf(text);
  const wins = windowsOf(text);
  const single = o.positions.length === 1;
  const near = (a: number | null | undefined, b: number) => a !== null && a !== undefined && Math.abs(a - b) < 0.006;
  // the window width of the text (a size «2.98 × 2.79» or «ширина …»), for the per-side panel check
  const sizeW = /(\d+(?:[.,]\d+)?)\s*(см|cm|м|m)?\s*[x×х*]\s*(\d+(?:[.,]\d+)?)/iu.exec(text);
  const windowW = sizeW ? r3(metres(sizeW[1], sizeW[2])) : widths[0] ?? null;

  for (const p of o.positions) {
    const blind = p.productType === "blinds" || !!p.blind;
    const roman = p.productType === "roman" || p.blocks.some((b) => b.kind === "roman");
    // a curtain with only a price / ratio said and no fabric name (№435): it is a curtain all the same — calculated, name asked
    if (!blind && !roman && !p.blocks.length && (price !== null || ratio !== null)) p.blocks.push({ kind: "curtain", fabric: "", fold: ratio, priceEur: price, rollWidthM: null });
    const curtains = p.blocks.filter(isCurtainBlock);
    // heights: one height said → every position without one; the size of the position wins
    if (p.heightM === null && heights.length === 1) p.heightM = heights[0];
    // the cornice: length, and the cornice IS the window width (owner) — both ways when one is missing
    const hasCornice = cornice !== null || !!phrase || (runners && curtains.length > 0);
    if (hasCornice && !blind && (curtains.length || roman || single)) p.cornice = true;
    if (p.corniceM === null && cornice !== null && single) p.corniceM = cornice;
    if (p.widthM === null && p.corniceM !== null) p.widthM = p.corniceM;
    if (p.widthM === null && widths.length === 1 && single) p.widthM = widths[0];
    if (p.cornice && phrase) {
      // the text's cornice wins over the model's choice (colour / profile said differently → corrected)
      const had = (p.corniceProfile ?? "").trim();
      const prof = phrase.profile ?? profileNameOf(had) ?? "KS";
      const col = phrase.colour ?? colourOf(had);
      p.corniceProfile = [prof, col ?? ""].filter(Boolean).join(" ");
    }
    if (p.cornice && runners) p.runners = true;
    // the fabric price: the one curtain without a price takes it
    if (price !== null) { const free = curtains.filter((b) => b.priceEur === null || b.priceEur === undefined); if (curtains.length === 1 && free.length === 1) free[0].priceEur = price; }
    if (ratio !== null) for (const b of curtains) if (b.fold === null || b.fold === undefined) b.fold = ratio;
    if (wave) for (const b of curtains) b.tape = WAVE_TAPE;
    // extras the fields already carry: the tape, the cord, the cornice itself
    p.extras = p.extras.filter((e) => {
      const s = `${e.name} ${e.variant}`;
      if (wave && curtains.length && TAPE_EXTRA.test(s)) return false;
      if (p.runners && RUNNER_EXTRA.test(s)) return false;
      if (p.cornice && CORNICE_EXTRA.test(s) && e.priceEur === null) return false;
      return true;
    });
    // per-side panel widths are not the window (owner №437): the curtains span the window width
    if (side?.spans && windowW !== null && !near(windowW, side.width) && (near(p.widthM, side.width) || near(p.widthM, 2 * side.width))) {
      p.widthM = windowW;
      if (p.windows === 2) p.windows = 1;
    }
    p.unread = (p.unread ?? []).filter(isRealFact);
    p.note = ownText(p.note, text);
    // «проверить» about what the text has now given
    p.toCheck = p.toCheck.filter((c) => !((/ширин/iu.test(c) && p.widthM !== null) || (/высот/iu.test(c) && p.heightM !== null) || (/карниз/iu.test(c) && p.corniceM !== null)
      || (/цен\p{L}*\s+ткан/iu.test(c) && curtains.every((b) => b.priceEur != null)) || (/сборк/iu.test(c) && curtains.every((b) => b.fold != null))));
  }
  // panels: per measured window («окно 1 … пара полотен; окно 2 … одно полотно»), else the one said for the whole text
  const all = panelsOf(text.replace(new RegExp(String.raw`по\s+${N}\s*${UNIT}\s*(?:с\s+каждой\s+стороны|на\s+(?:каждую\s+)?сторону)`, "giu"), " "));
  o.positions.forEach((p, i) => {
    const w = wins.length > 1 ? wins.find((x) => near(p.widthM, x.width)) ?? (wins.length === o.positions.length ? wins[i] : undefined) : undefined;
    // a window's own words win over the model's answer; words for the whole text fill only what is empty
    const own = w?.panels ?? null;
    const said = own ?? (single || wins.length > 1 ? all : null);
    // nothing about panels in the text: the model has no basis for «2 полотна» on a tulle — it stays at the rule (one panel, owner 08.12;
    // смета №443: the sheet sews a tulle with 2 side edges, the model's «2 panels» made it 4 → 25.4 m of sewing instead of 19.8)
    if (!said) { for (const b of p.blocks) if (b.kind === "tulle") b.panels = null; return; }
    for (const b of p.blocks) if (isCurtainBlock(b) && (own || b.panels === null || b.panels === undefined)) b.panels = said;
  });
  o.notes = ownText(o.notes, text);
  return o;
}
