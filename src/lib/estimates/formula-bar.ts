/**
 * The text of a cell's formula in the formula bar of the estimate editor (owner 16.12, «как в Excel»): the whole formula, readable and
 * editable as it is. Comma decimals (as typed in Latvia), × for multiplication, rounding in words the parser reads back
 * (⌈x⌉₀.₁ → «округлить_вверх(x; 0,1)»). Pure: browser and server.
 *  - a hand formula (`qf`, CellFormula.hand): itself — «=высота × 12 + 0,3»;
 *  - an automatic one (`fx`): the system formula with its numbers — «=(2,7 × 4 + 9,4 × 7) × 1,5»; typing over it makes it a hand formula;
 *  - no formula: the number itself («9,3»).
 */
import type { CellFormula } from "./calc";
import { fnum, prettyFormula, renderFx, type Fx } from "./formula";

const SUB = "₀₁₂₃₄₅₆₇₈₉";
const comma = (s: string) => s.replace(/(\d)\.(\d)/g, "$1,$2");

/** ⌈x⌉₀.₁ / ⌈x⌉ → округлить_вверх(x; 0.1) / округлить_вверх(x; 1); round / max / min → their words. Innermost first. */
function ceilToWords(s: string): string {
  let prev = "";
  let out = s;
  while (prev !== out) {
    prev = out;
    out = out.replace(/⌈([^⌈⌉]*)⌉([₀-₉.]*)/g, (_, x: string, sub: string) => {
      const step = sub ? Number(sub.replace(/[₀-₉]/g, (c) => String(SUB.indexOf(c)))) : 1;
      return `округлить_вверх(${x.trim()}; ${fnum(step || 1)})`;
    });
  }
  return out.replace(/\bround\(/g, "округлить(").replace(/\bmax\(/g, "макс(").replace(/\bmin\(/g, "мин(");
}

/** The system formula with its numbers, as the bar shows it: «=(2,7 × 4 + 9,4 × 7) × 1,5». */
export function sysFormulaText(fx: Fx): string {
  return "=" + comma(ceilToWords(renderFx(fx)));
}

/** A hand formula as the bar shows it: «=высота × 12 + 0,3». */
export function handFormulaText(src: string): string {
  return "=" + comma(ceilToWords(prettyFormula(src)));
}

/** What the bar shows for a cell: its hand formula, else the system formula with numbers, else the number (`plain`). */
export function barFormulaText(f: CellFormula | undefined, plain: string): string {
  if (f?.hand) return handFormulaText(f.text);
  if (f?.fx) return sysFormulaText(f.fx);
  if (f?.text) return "=" + comma(ceilToWords(f.text));
  return plain;
}
