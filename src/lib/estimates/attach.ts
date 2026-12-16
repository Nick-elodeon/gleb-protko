/**
 * Which rows of a window belong INSIDE a curtain block (owner 16.12, №439): lining «Odere» / блэкаут, a sewn-on decorative tape,
 * fringe, tassels, braid, the curtain tape, the bottom fabric «Audums (apakša)». Everything else — cornice, rails, brackets,
 * holders, wall hooks, end caps (наконечники), blinds, montage, delivery — stays a row of «Papildus pakalpojumi».
 *
 * One pure helper for the editor (window-block) and the client PDF. A row stored with `attach` goes to that block; a row stored
 * before `attach` existed is classified here at display time only (stored data is never rewritten, totals are not touched).
 */
import type { BlockInput, ExtraInput, PositionInput } from "./types";

export type AttachKind = "lining" | "trim" | "bottom";

/** A line that is a blind (the same words as the smart fill): shown in the window's «Žalūzijas» block, priced from a supplier. */
export const looksLikeBlind = (s: string) => /žalūz|жалюз|rullo|рулон|plis|плисс|kaset|кассет|rolet|tīkl|москит/iu.test(s);

/** Never inside a curtain: cornice / rails / brackets / holders / montage / hooks / end caps / delivery. */
const NEVER_WORDS = /карниз|шин[аыу]|кроншт|монтаж|подхват|tieback|держател|kronšt|sliede|stang|cornice|montāž|наконечн|uzgal|finial|āķ|крюч|\bhook|atsēj|piegād|достав|transport|delivery|профил|profil/iu;
const BOTTOM_WORDS = /apakš|(^|[^\p{L}])низ([^\p{L}]|$)|нижн\p{L}*\s+(част|полос|ткан)|\bbottom\b/iu;
const LINING_WORDS = /подклад|лайнинг|лайнер|одер[еи]|odere|oderi|lining|блэкаут|блекаут|blackout|black-out|dimout/iu;
const TRIM_WORDS = /декоратив\p{L}*\s+лент|лент\p{L}*\s+декоратив|бахром|кисточ|кисти|помпон|тесьм|галун|кант([^\p{L}]|$)|fringe|tassel|dekorat\p{L}*\s+lent|bārkst|(^|[^\p{L}])kist|pušķ|\btrim\b|шторн\p{L}*\s+лент|aizkaru\s+lent|^\s*(lente|lenta|лента)([^\p{L}]|$)/iu;

/** What a row is by its words: the curtain's lining, a sewn-on trim / tape, the bottom fabric, or null (an ordinary extra). */
export function rowKind(name: string, variant = ""): AttachKind | null {
  const text = `${name} ${variant}`;
  if (looksLikeBlind(text) || NEVER_WORDS.test(name)) return null;
  if (BOTTOM_WORDS.test(text)) return "bottom";
  if (LINING_WORDS.test(text)) return "lining";
  if (TRIM_WORDS.test(text)) return "trim";
  return null;
}

/** Dense curtain blocks: the ones a lining / trim / bottom can belong to. */
export const DENSE_KINDS: readonly string[] = ["curtain", "blackout"];
const squash = (x: string) => x.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** The dense curtains of a window whose fabric the text names (≥ 3 letters), in block order. */
export function namedDense(blocks: readonly Pick<BlockInput, "id" | "kind" | "lines">[], text: string) {
  const sq = squash(text);
  return blocks.filter((b) => DENSE_KINDS.includes(b.kind)).filter((b) => { const f = squash(b.lines.fabric.name); return f.length >= 3 && sq.includes(f); });
}

/** The index of the dense curtain a row goes into: the one whose fabric it names, else the only dense curtain; several, none named → null. */
export function denseTarget(blocks: readonly Pick<BlockInput, "id" | "kind" | "lines">[], text: string): number | null {
  const named = namedDense(blocks, text);
  if (named.length === 1) return blocks.indexOf(named[0]);
  const dense = blocks.filter((b) => DENSE_KINDS.includes(b.kind));
  return dense.length === 1 ? blocks.indexOf(dense[0]) : null;
}

type Row = Pick<ExtraInput, "attach" | "name" | "variant"> & Partial<Pick<ExtraInput, "rail" | "supplier">>;

/**
 * The index of the block an extra row is shown / printed in; null — a row of «Papildus pakalpojumi» («Карниз и монтаж»).
 * Stored `attach` wins (a block that is gone → null); a row without it is classified by its words.
 */
export function attachedTo(p: Pick<PositionInput, "blocks">, e: Row): number | null {
  if (e.attach) {
    const i = p.blocks.findIndex((b) => b.id === e.attach!.block);
    return i < 0 ? null : i;
  }
  if (e.rail || e.supplier) return null;
  if (!rowKind(e.name, e.variant)) return null;
  return denseTarget(p.blocks, `${e.name} ${e.variant}`);
}
