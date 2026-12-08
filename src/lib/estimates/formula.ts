/**
 * Formulas of the estimate cells, like a spreadsheet: every automatic number carries the formula it came from, with the real
 * numbers («⌈2.4 × 2 + 0.18⌉₀.₁ = 5»), and a person can type a formula of their own («=2.4*2+0.3»). Pure: browser and server.
 *
 * Fx — an automatic formula: a template with named coefficients. `v` holds the numbers, `k` says where a coefficient comes from
 * (so «по умолчанию для новых смет» can write it back): `smart:<path in rules.smart>`, `rules:<path in EstimateRules>`,
 * `price:<catalog code>` (euros in `v`, cents in the catalog). Free text formulas (typed by hand) are plain strings.
 *
 * Grammar: numbers with «.» or «,» decimal; + − - × * ÷ / ( ); ⌈x⌉ with an optional subscript step ⌈x⌉₀.₁ (no subscript = 1);
 * ceil(x) = up to 0.1, ceil(x; step), round(x), max(a; b), min(a; b); an optional leading «=».
 */
export type Fx = { t: string; v: Record<string, number>; k?: Record<string, string>; unit?: "eur"; o?: Record<string, number> };

/** The formula with edited numbers; the first edit remembers the suggested ones (`o`) for ↺. */
export const withValues = (fx: Fx, v: Record<string, number>): Fx => ({ ...fx, v: { ...fx.v, ...v }, o: fx.o ?? fx.v });
/** ↺: the suggested numbers back. */
export const originalFx = (fx: Fx | null | undefined): Fx | null => (fx ? (fx.o ? { t: fx.t, v: fx.o, ...(fx.k ? { k: fx.k } : {}), ...(fx.unit ? { unit: fx.unit } : {}) } : fx) : null);

const SUB: Record<string, string> = { "₀": "0", "₁": "1", "₂": "2", "₃": "3", "₄": "4", "₅": "5", "₆": "6", "₇": "7", "₈": "8", "₉": "9" };
const TO_SUB: Record<string, string> = Object.fromEntries(Object.entries(SUB).map(([a, b]) => [b, a]));

/** 2.40 → «2.4»; up to 4 decimals, dot decimal (formulas read the same in every language). */
export const fnum = (n: number) => String(Math.round(n * 10000) / 10000);
/** Subscript step for ⌈…⌉: 0.1 → «₀.₁». */
export const subStep = (step: number) => fnum(step).split("").map((c) => TO_SUB[c] ?? c).join("");

/** The template with its numbers: «⌈{W} × {k} + {a}⌉₀.₁» + {W: 2.4, k: 2, a: 0.18} → «⌈2.4 × 2 + 0.18⌉₀.₁». */
export function renderFx(fx: Fx, v: Record<string, number> = fx.v): string {
  return fx.t.replace(/\{(\w+)\}/g, (m, name: string) => (name in v ? fnum(v[name]) : m));
}

type Tok = { k: "num"; v: number } | { k: "op"; v: string } | { k: "id"; v: string } | { k: "sub"; v: number };

function tokenize(src: string): Tok[] {
  const s = src.trim().replace(/^=/, "");
  const out: Tok[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9]/.test(c) || ((c === "." || c === ",") && /[0-9]/.test(s[i + 1] ?? ""))) {
      let j = i, seenSep = false;
      while (j < s.length) {
        const d = s[j];
        if (/[0-9]/.test(d)) { j++; continue; }
        // a comma or dot between digits is a decimal separator («2,4»); «, » before a space separates arguments
        if ((d === "." || d === ",") && !seenSep && /[0-9]/.test(s[j + 1] ?? "")) { seenSep = true; j++; continue; }
        break;
      }
      out.push({ k: "num", v: Number(s.slice(i, j).replace(",", ".")) });
      i = j;
      continue;
    }
    if (c in SUB || c === "." && out.length && out[out.length - 1].v === "⌉") {
      let j = i, txt = "";
      while (j < s.length && (s[j] in SUB || s[j] === "." || s[j] === "․")) { txt += SUB[s[j]] ?? "."; j++; }
      out.push({ k: "sub", v: Number(txt) });
      i = j;
      continue;
    }
    if (/[a-z]/i.test(c)) { let j = i; while (j < s.length && /[a-z]/i.test(s[j])) j++; out.push({ k: "id", v: s.slice(i, j).toLowerCase() }); i = j; continue; }
    const op = c === "×" || c === "·" ? "*" : c === "÷" || c === ":" ? "/" : c === "−" || c === "–" ? "-" : c === "," ? ";" : c;
    if ("+-*/();⌈⌉".includes(op)) { out.push({ k: "op", v: op }); i++; continue; }
    throw new FormulaError(`«${c}»`);
  }
  return out;
}

export class FormulaError extends Error {}

const ceilTo = (x: number, step: number) => { const q = Math.round((x / step) * 1e6) / 1e6; return Math.round(Math.ceil(q - 1e-9) * step * 1e6) / 1e6; };

/** Value of a formula; throws FormulaError on a broken one. */
export function evalFormula(src: string): number {
  const t = tokenize(src);
  let p = 0;
  const peek = () => t[p];
  const eat = (v: string) => { const x = t[p]; if (x && x.k === "op" && x.v === v) { p++; return true; } return false; };
  const need = (v: string) => { if (!eat(v)) throw new FormulaError(v); };
  const expr = (): number => {
    let a = term();
    for (;;) { if (eat("+")) a += term(); else if (eat("-")) a -= term(); else return a; }
  };
  const term = (): number => {
    let a = unary();
    for (;;) {
      if (eat("*")) a *= unary();
      else if (eat("/")) { const b = unary(); if (b === 0) throw new FormulaError("÷0"); a /= b; }
      else return a;
    }
  };
  const unary = (): number => (eat("-") ? -unary() : eat("+") ? unary() : atom());
  const args = (): number[] => { need("("); const xs = [expr()]; while (eat(";")) xs.push(expr()); need(")"); return xs; };
  const atom = (): number => {
    const x = peek();
    if (!x) throw new FormulaError("…");
    if (x.k === "num") { p++; return x.v; }
    if (eat("(")) { const v = expr(); need(")"); return v; }
    if (eat("⌈")) {
      const v = expr();
      need("⌉");
      const s = peek();
      if (s && s.k === "sub") { p++; return ceilTo(v, s.v || 1); }
      return ceilTo(v, 1);
    }
    if (x.k === "id") {
      p++;
      const xs = args();
      if (x.v === "ceil") return ceilTo(xs[0], xs[1] ?? 0.1);
      if (x.v === "round") return Math.round(xs[0]);
      if (x.v === "max") return Math.max(...xs);
      if (x.v === "min") return Math.min(...xs);
      throw new FormulaError(x.v);
    }
    throw new FormulaError(String(x.v));
  };
  const v = expr();
  if (p < t.length) throw new FormulaError(String(t[p].v));
  if (!Number.isFinite(v)) throw new FormulaError("∞");
  return Math.round(v * 1e6) / 1e6;
}

/** Is the typed text a formula (operators, ⌈⌉, a function or «=»), not just a number? */
export const isFormula = (s: string) => /^\s*=/.test(s) || /[+×*÷/⌈()]|\d\s*[-−]\s*\d|[a-z]\(/i.test(s.replace(/^\s*-/, ""));

/** Formula text for an input: «=2.4*2+0.3» / «2,4 × 2» → canonical display («2.4 × 2 + 0.3»). */
export function prettyFormula(src: string): string {
  return src.trim().replace(/^=/, "").replace(/\*/g, " × ").replace(/\//g, " ÷ ").replace(/(\d),(\d)/g, "$1.$2").replace(/\s*([+×÷])\s*/g, " $1 ").replace(/\s+/g, " ").trim();
}
