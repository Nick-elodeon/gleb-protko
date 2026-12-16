/**
 * «Ткань с рисунком» (owner 16.12): «если ткань с рисунком — у неё обязательно будет раппорт; нужно добавлять дополнительные 50 см ко
 * всему объёму этой ткани». The words («с рисунком», «рисунок», «раппорт», «ar rakstu», «zīmējums», «rakstains») mark the fabric block
 * they are about as `patterned`; «без рисунка» / «bez raksta» marks it plain (wins over the fabric family). Both parse paths (the model
 * and the simple parser) go through `applyPatternFacts`; the model's own `patterned: true` stays only when the text says so.
 * The +0.50 itself is the registry slot «fabric.repeat» (smart/index.ts). Pure: browser and server.
 */
import type { EstimateParseOutput } from "./parse";

type Block = EstimateParseOutput["positions"][number]["blocks"][number];

/**
 * A pattern / repeat word; group 1 = a negation before it («без рисунка», «bez raksta»). «на рисунке», «по рисунку», «см. рисунок» are
 * a drawing (a sketch), not a pattern.
 */
const PATTERN = /(?<!\p{L})(?<!(?:на|по|см\.?)\s+)(без\s+|bez\s+|нет\s+)?(?:с\s+|ar\s+)?(?:рисун\p{L}*|раппорт\p{L}*|рапорт\p{L}*|узор\p{L}*|орнамент\p{L}*|rapport\p{L}*|raport\p{L}*|rakst(?:u|a|s|ain\p{L}*)(?!\p{L})|zīmējum\p{L}*|zimejum\p{L}*)/giu;
/** Is anything said about a pattern / repeat. */
export const saysPattern = (text: string) => new RegExp(PATTERN.source, "iu").test(text);

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ");
const KIND_WORDS: [RegExp, Block["kind"]][] = [[/тюл|вуал|tills|tilla/iu, "tulle"], [/плотн|блэкаут|блекаут|затемн|blackout|aptumš/iu, "blackout"], [/портьер|штор|бархат|aizkar|samt/iu, "curtain"]];

/** Where a block's fabric is named in the (folded) text: every index of its full name, else of its first word (≥ 3 letters). */
function placesOf(t: string, b: Block): number[] {
  const name = fold(b.fabric).trim();
  if (!name) return [];
  const find = (k: string) => { const out: number[] = []; for (let i = t.indexOf(k); i >= 0; i = t.indexOf(k, i + 1)) out.push(i); return out; };
  const full = find(name);
  if (full.length) return full;
  const head = name.split(" ")[0];
  return head.length >= 3 ? find(head) : [];
}

/** The `patterned` facts of the text put on the fabric blocks they are about (see the module comment). */
export function applyPatternFacts(text: string, out: EstimateParseOutput): EstimateParseOutput {
  const o = structuredClone(out);
  const fabrics: Block[] = o.positions.flatMap((p) => p.blocks.filter((b) => b.kind !== "roman"));
  const said = saysPattern(text);
  // the model's «patterned» must be in the text
  if (!said) { for (const b of fabrics) if (b.patterned) b.patterned = null; return o; }
  const t = fold(text);
  const sentenceAt = (i: number) => {
    const cut = /[;\n]|\.(?!\d)/g;
    let start = 0, end = t.length;
    for (const m of t.matchAll(cut)) { const k = m.index ?? 0; if (k < i) start = k + 1; else { end = k; break; } }
    return [start, end] as const;
  };
  const unread: string[] = [];
  for (const m of t.matchAll(new RegExp(PATTERN.source, "giu"))) {
    const at = m.index ?? 0;
    const value = !m[1];
    const [s0, s1] = sentenceAt(at);
    // the fabric named nearest before the words in the same sentence, else right after them
    let target: Block[] = [];
    let best = -1;
    for (const b of fabrics) for (const i of placesOf(t, b)) if (i >= s0 && i < at && i > best) { best = i; target = [b]; }
    if (!target.length) {
      let first = Infinity;
      for (const b of fabrics) for (const i of placesOf(t, b)) if (i > at && i < s1 && i < first) { first = i; target = [b]; }
    }
    // a kind word in the sentence («портьеры с рисунком») → the blocks of that kind
    if (!target.length) {
      const kinds = KIND_WORDS.filter(([re]) => re.test(t.slice(s0, s1))).map(([, k]) => k);
      if (kinds.length === 1) target = fabrics.filter((b) => b.kind === kinds[0] || (kinds[0] === "curtain" && b.kind === "blackout" && !fabrics.some((x) => x.kind === "curtain")));
    }
    // one fabric in the text (or one dense fabric next to tulle) → that fabric
    if (!target.length) {
      const names = new Set(fabrics.map((b) => fold(b.fabric).trim()));
      const dense = fabrics.filter((b) => b.kind !== "tulle");
      if (names.size === 1) target = fabrics;
      else if (new Set(dense.map((b) => fold(b.fabric).trim())).size === 1) target = dense;
    }
    if (!target.length) { unread.push(m[0].trim()); continue; }
    for (const b of target) b.patterned = value;
  }
  if (unread.length) for (const p of o.positions) p.unread = [...new Set([...(p.unread ?? []), ...unread])].slice(0, 8);
  return o;
}
