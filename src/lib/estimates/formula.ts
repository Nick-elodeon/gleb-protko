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
 * Words (owner 15.12, «как в Google Sheets»): высота, ширина, карниз, лента, ткань, полотна, сборка, окна — also LV (augstums, platums,
 * karnīze, lente, audums…) and the letters (H, W, B, L, A, n, k, N) — read the sizes of the row they are typed in (`FxVars`), live:
 * «=высота*12+лента*3» is kept as a formula and recalculated when the window size, the ratio or the tape changes (calc.ts).
 */
import { CTX_ALL_WORDS, CTX_WORDS, ctxOf, phraseWords, type CtxKey } from "./formula-ctx";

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

// ------------------------------------------------------------------ words of a formula: the sizes of the row

/** H высота · W ширина окна · B карниз · L лента этого изделия · A ткань этого изделия · n полотна · k сборка · N окна. */
export const REFS = ["H", "W", "B", "L", "A", "n", "k", "N"] as const;
export type RefName = (typeof REFS)[number];
/** The values the words of a formula read (the sizes of the row it is typed in); a missing one is «not known here». */
export type FxVars = Partial<Record<RefName, number>>;
/** The canonical word (stored, RU — the editor's language), the LV word and the other spellings (forms, letters). */
export const REF_WORDS: Record<RefName, { ru: string; lv: string; alias: string[] }> = {
  H: { ru: "высота", lv: "augstums", alias: ["высоты", "высоту", "augstuma", "h"] },
  W: { ru: "ширина", lv: "platums", alias: ["ширины", "ширину", "platuma", "w"] },
  B: { ru: "карниз", lv: "karnīze", alias: ["карниза", "karnīzes", "b"] },
  L: { ru: "лента", lv: "lente", alias: ["ленты", "ленту", "lentes", "l"] },
  A: { ru: "ткань", lv: "audums", alias: ["ткани", "auduma", "a"] },
  n: { ru: "полотна", lv: "paneļi", alias: ["полотен", "полотно", "paneļu", "panelis"] },
  k: { ru: "сборка", lv: "krokojums", alias: ["сборки", "сборку", "krokojuma"] },
  N: { ru: "окна", lv: "logi", alias: ["окон", "окно", "logu"] },
};
/** Letters are case-sensitive where they differ (n полотна, N окна; k сборка); H W B L A also lower-case. */
const LETTERS: Record<string, RefName> = { H: "H", W: "W", B: "B", L: "L", A: "A", n: "n", N: "N", k: "k", K: "k" };
const fold = (w: string) => w.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/ё/g, "е");
const WORDS = new Map<string, RefName>();
for (const r of REFS) for (const w of [REF_WORDS[r].ru, REF_WORDS[r].lv, ...REF_WORDS[r].alias]) if (w.length > 1) WORDS.set(fold(w), r);

/** The reference a word / letter names, or null. */
export function refOf(word: string): RefName | null {
  if (LETTERS[word]) return LETTERS[word];
  return WORDS.get(fold(word)) ?? (word.length === 1 ? LETTERS[word.toUpperCase()] ?? null : null);
}

function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)] as number[]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
/** The closest word for a typo («высотта» → «высота», «platms» → «platums»), in the language it was typed in; null if none is close. */
export function suggestWord(word: string): string | null {
  const w = fold(word);
  if (w.length < 3) return null;
  const latin = /^[a-z]+$/.test(w);
  let best: string | null = null, bestD = Infinity;
  for (const r of REFS) for (const cand of [REF_WORDS[r].ru, REF_WORDS[r].lv, ...REF_WORDS[r].alias]) {
    if (cand.length < 3 || /^[a-z]+$/.test(fold(cand)) !== latin) continue;
    const dist = editDistance(w, fold(cand));
    if (dist < bestD) { bestD = dist; best = latin ? REF_WORDS[r].lv : REF_WORDS[r].ru; }
  }
  for (const c of CTX_ALL_WORDS) {
    const f = fold(c.word);
    if (/^[a-z_]+$/.test(f) !== latin) continue;
    const dist = editDistance(w, f);
    if (dist < bestD) { bestD = dist; best = c.word; }
  }
  return best !== null && bestD <= Math.max(1, Math.floor(w.length / 3)) ? best : null;
}

type Tok = { k: "num"; v: number } | { k: "op"; v: string } | { k: "id"; v: string } | { k: "sub"; v: number };

function tokenize(src: string): Tok[] {
  const s = phraseWords(src.trim().replace(/^=/, ""));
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
    if (/[\p{L}_]/u.test(c)) { let j = i; while (j < s.length && /[\p{L}\p{M}_\d]/u.test(s[j])) j++; out.push({ k: "id", v: s.slice(i, j) }); i = j; continue; }
    // comparisons (registry formulas, 16.12): < > <= >= = <> ≠ ≤ ≥
    const two = s.slice(i, i + 2);
    if (two === "<=" || two === ">=" || two === "<>" || two === "!=" || two === "==") { out.push({ k: "op", v: two === "!=" ? "<>" : two === "==" ? "=" : two }); i += 2; continue; }
    if (c === "≤" || c === "≥" || c === "≠") { out.push({ k: "op", v: c === "≤" ? "<=" : c === "≥" ? ">=" : "<>" }); i++; continue; }
    if (c === "<" || c === ">" || c === "=") { out.push({ k: "op", v: c }); i++; continue; }
    const op = c === "×" || c === "·" ? "*" : c === "÷" || c === ":" ? "/" : c === "−" || c === "–" ? "-" : c === "," ? ";" : c;
    if ("+-*/();⌈⌉".includes(op)) { out.push({ k: "op", v: op }); i++; continue; }
    throw new FormulaError(`«${c}»`, "char", c);
  }
  return out;
}

/**
 * A formula that does not read. `code`: word — an unknown word (`hint` — the closest known one); noValue — a known word this row has
 * no value for (delivery has no window; «лента» in the tape row itself); char — a sign it does not know; div0; syntax.
 */
export class FormulaError extends Error {
  constructor(message: string, public code: "word" | "noValue" | "char" | "div0" | "syntax" = "syntax", public word?: string, public hint?: string | null) { super(message); }
}

const ceilTo = (x: number, step: number) => { const q = Math.round((x / step) * 1e6) / 1e6; return Math.round(Math.ceil(q - 1e-9) * step * 1e6) / 1e6; };
const roundTo = (x: number, step: number) => { const q = Math.round((x / step) * 1e6) / 1e6; return Math.round(Math.round(q) * step * 1e6) / 1e6; };

/**
 * Functions (owner 16.12, «Правила расчёта»): ceil / round / max / min as before, and their words — округлить_вверх(x; шаг = 1),
 * округлить(x; шаг = 1), макс, мин, если(условие; да; нет) — LV noapaļot_uz_augšu, noapaļot, maks, min, ja. Conditions: < > <= >= = <>,
 * и / или / не (LV un / vai / ne). `ceil(x)` keeps its step 0.1 (cell formulas typed before 16.12).
 */
const FN: Record<string, "ceil" | "ceil1" | "round" | "max" | "min" | "if"> = {
  ceil: "ceil", round: "round", max: "max", min: "min", if: "if",
  "округлить_вверх": "ceil1", "округлитьвверх": "ceil1", "вверх": "ceil1", "noapalot_uz_augsu": "ceil1", "augsup": "ceil1",
  "округлить": "round", "noapalot": "round", "макс": "max", "максимум": "max", "maks": "max", "мин": "min", "минимум_из": "min",
  "если": "if", "ja": "if",
};
const AND = new Set(["и", "and", "un"]), OR = new Set(["или", "or", "vai"]), NOT = new Set(["не", "not", "ne"]);
const foldFn = (w: string) => w.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/ё/g, "е");

type Node =
  | { t: "num"; v: number }
  | { t: "ref"; name: string; word: string }
  | { t: "neg"; a: Node }
  | { t: "not"; a: Node }
  | { t: "bin"; op: string; a: Node; b: Node }
  | { t: "ceil"; a: Node; step: number }
  | { t: "fn"; fn: (typeof FN)[string]; args: Node[]; word: string };

/** Variables of an evaluation: the row's sizes (H, W, …) and the context words of a registry formula (rw, drops, …). */
export type EvalVars = FxVars & Partial<Record<CtxKey, number>>;

function parse(src: string): Node {
  const t = tokenize(src);
  let p = 0;
  const peek = () => t[p];
  const eat = (v: string) => { const x = t[p]; if (x && x.k === "op" && x.v === v) { p++; return true; } return false; };
  const eatWord = (set: Set<string>) => { const x = t[p]; if (x && x.k === "id" && set.has(x.v.toLowerCase()) && !(t[p + 1]?.k === "op" && t[p + 1].v === "(")) { p++; return true; } return false; };
  const need = (v: string) => { if (!eat(v)) throw new FormulaError(v, "syntax"); };
  const or = (): Node => { let a = and(); while (eatWord(OR)) a = { t: "bin", op: "or", a, b: and() }; return a; };
  const and = (): Node => { let a = not(); while (eatWord(AND)) a = { t: "bin", op: "and", a, b: not() }; return a; };
  const not = (): Node => (eatWord(NOT) ? { t: "not", a: not() } : cmp());
  const cmp = (): Node => {
    const a = expr();
    for (const op of ["<=", ">=", "<>", "<", ">", "="]) if (eat(op)) return { t: "bin", op, a, b: expr() };
    return a;
  };
  const expr = (): Node => {
    let a = term();
    for (;;) { if (eat("+")) a = { t: "bin", op: "+", a, b: term() }; else if (eat("-")) a = { t: "bin", op: "-", a, b: term() }; else return a; }
  };
  const term = (): Node => {
    let a = unary();
    for (;;) {
      if (eat("*")) a = { t: "bin", op: "*", a, b: unary() };
      else if (eat("/")) a = { t: "bin", op: "/", a, b: unary() };
      else return a;
    }
  };
  const unary = (): Node => (eat("-") ? { t: "neg", a: unary() } : eat("+") ? unary() : atom());
  const args = (): Node[] => { need("("); const xs = [or()]; while (eat(";")) xs.push(or()); need(")"); return xs; };
  const atom = (): Node => {
    const x = peek();
    if (!x) throw new FormulaError("…", "syntax");
    if (x.k === "num") { p++; return { t: "num", v: x.v }; }
    if (eat("(")) { const v = or(); need(")"); return v; }
    if (eat("⌈")) {
      const v = expr();
      need("⌉");
      const s = peek();
      if (s && s.k === "sub") { p++; return { t: "ceil", a: v, step: s.v || 1 }; }
      return { t: "ceil", a: v, step: 1 };
    }
    if (x.k === "id") {
      p++;
      const nx = t[p];
      if (nx && nx.k === "op" && nx.v === "(") {
        const fn = FN[foldFn(x.v)];
        if (!fn) throw new FormulaError(x.v, "word", x.v, null);
        const xs = args();
        if (fn === "if" && xs.length !== 3) throw new FormulaError(x.v, "syntax");
        return { t: "fn", fn, args: xs, word: x.v };
      }
      const r = refOf(x.v) ?? ctxOf(x.v);
      if (!r) throw new FormulaError(x.v, "word", x.v, suggestWord(x.v));
      return { t: "ref", name: r, word: x.v };
    }
    throw new FormulaError(String(x.v), "syntax");
  };
  const v = or();
  if (p < t.length) throw new FormulaError(String(t[p].v), "syntax");
  return v;
}

function run(n: Node, vars: EvalVars | undefined): number {
  switch (n.t) {
    case "num": return n.v;
    case "ref": {
      const val = (vars as Record<string, number | undefined> | undefined)?.[n.name];
      if (val === undefined || !Number.isFinite(val)) throw new FormulaError(n.word, "noValue", n.name in REF_WORDS ? REF_WORDS[n.name as RefName].ru : CTX_WORDS[n.name as CtxKey].ru);
      return val;
    }
    case "neg": return -run(n.a, vars);
    case "not": return run(n.a, vars) ? 0 : 1;
    case "ceil": return ceilTo(run(n.a, vars), n.step);
    case "bin": {
      if (n.op === "and") return run(n.a, vars) && run(n.b, vars) ? 1 : 0;
      if (n.op === "or") return run(n.a, vars) || run(n.b, vars) ? 1 : 0;
      const a = run(n.a, vars), b = run(n.b, vars);
      const eq = Math.abs(a - b) < 1e-9;
      switch (n.op) {
        case "+": return a + b;
        case "-": return a - b;
        case "*": return a * b;
        case "/": if (b === 0) throw new FormulaError("÷0", "div0"); return a / b;
        case "<": return a < b && !eq ? 1 : 0;
        case ">": return a > b && !eq ? 1 : 0;
        case "<=": return a < b || eq ? 1 : 0;
        case ">=": return a > b || eq ? 1 : 0;
        case "=": return eq ? 1 : 0;
        case "<>": return eq ? 0 : 1;
      }
      throw new FormulaError(n.op, "syntax");
    }
    case "fn": {
      if (n.fn === "if") return run(n.args[0], vars) ? run(n.args[1], vars) : run(n.args[2], vars);
      const xs = n.args.map((a) => run(a, vars));
      if (n.fn === "ceil") return ceilTo(xs[0], xs[1] ?? 0.1);
      if (n.fn === "ceil1") { if (xs[1] !== undefined && !(xs[1] > 0)) throw new FormulaError(n.word, "div0"); return ceilTo(xs[0], xs[1] ?? 1); }
      if (n.fn === "round") { if (xs[1] === undefined) return Math.round(xs[0]); if (!(xs[1] > 0)) throw new FormulaError(n.word, "div0"); return roundTo(xs[0], xs[1]); }
      if (n.fn === "max") return Math.max(...xs);
      return Math.min(...xs);
    }
  }
}

/** Value of a formula; words read `vars` (the sizes of the row, the context of a registry formula). Throws FormulaError on a broken one. */
export function evalFormula(src: string, vars?: EvalVars): number {
  const v = run(parse(src), vars);
  if (!Number.isFinite(v)) throw new FormulaError("∞", "div0");
  return Math.round(v * 1e6) / 1e6;
}

/** Does the formula read (no value needed): syntax, known words and functions. Throws FormulaError otherwise. */
export function checkFormula(src: string): void {
  parse(src);
}

/** Every word (row size or context) a formula reads, as keys, in order, without repeats. */
export function wordsOf(src: string): string[] {
  const out: string[] = [];
  const walk = (n: Node) => {
    if (n.t === "ref") { if (!out.includes(n.name)) out.push(n.name); return; }
    if (n.t === "neg" || n.t === "not" || n.t === "ceil") walk(n.a);
    else if (n.t === "bin") { walk(n.a); walk(n.b); }
    else if (n.t === "fn") n.args.forEach(walk);
  };
  walk(parse(src));
  return out;
}

/** Is the typed text a formula (operators, ⌈⌉, a function, a word or «=»), not just a number? */
export const isFormula = (s: string) => /^\s*=/.test(s) || /[+×*÷/⌈()]|\d\s*[-−]\s*\d|\p{L}/iu.test(s.replace(/^\s*-/, ""));

/** The words a formula reads (live references), in order, without repeats; unknown words are left out. */
export function refsOf(src: string | null | undefined): RefName[] {
  if (!src) return [];
  let toks: Tok[];
  try { toks = tokenize(src); } catch { return []; }
  const out: RefName[] = [];
  toks.forEach((x, i) => {
    if (x.k !== "id") return;
    const nx = toks[i + 1];
    if (nx && nx.k === "op" && nx.v === "(") return;
    const r = refOf(x.v);
    if (r && !out.includes(r)) out.push(r);
  });
  return out;
}
/** A formula with words: recalculated live from the row's sizes. */
export const hasRefs = (src: string | null | undefined) => refsOf(src).length > 0;

/** Every word / letter of a reference as its canonical RU word («H*12+lente*3» → «высота*12+лента*3»); functions stay. */
const canonWords = (s: string) => s.replace(/[\p{L}_][\p{L}\p{M}_\d]*(\s*\()?/gu, (m: string, call?: string) => {
  if (call) return m;
  const r = refOf(m);
  return r ? REF_WORDS[r].ru : m;
});

/** Formula text for an input: «=2.4*2+0.3» / «2,4 × 2» / «=H*12+lente*3» → canonical display («2.4 × 2 + 0.3», «высота × 12 + лента × 3»). */
export function prettyFormula(src: string): string {
  return canonWords(src.trim().replace(/^=/, "")).replace(/\*/g, " × ").replace(/\//g, " ÷ ").replace(/(\d),(\d)/g, "$1.$2").replace(/\s*([+×÷])\s*/g, " $1 ").replace(/\s+/g, " ").trim();
}

/** The numbers of a formula with words: «высота × 12 + лента × 3» + {H: 2.5, L: 5.1} → «2.5 × 12 + 5.1 × 3». */
export function substFormula(src: string, vars: FxVars): string {
  return prettyFormula(src).replace(/[\p{L}_][\p{L}\p{M}_\d]*(\s*\()?/gu, (m: string, call?: string) => {
    if (call) return m;
    const r = refOf(m);
    return r && vars[r] !== undefined ? fnum(vars[r]!) : m;
  });
}

/** ⌈x⌉₀.₁ → ceil(x; 0.1), ⌈x⌉ → ceil(x; 1): what a person can type. */
const ceilWords = (s: string) => s.replace(/⌈([^⌈⌉]*)⌉([₀-₉.]*)/g, (_, x: string, sub: string) => `ceil(${x}; ${sub ? fnum(Number(sub.replace(/[₀-₉]/g, (c) => SUB[c]))) : "1"})`);

/** A stored formula as the person edits it: «высота × 12 + 0.3» → «=высота*12+0,3». */
export function editText(src: string): string {
  return "=" + ceilWords(src.trim().replace(/^=/, "")).replace(/\s*×\s*/g, "*").replace(/\s*÷\s*/g, "/").replace(/\s*([+\-−])\s*/g, "$1").replace(/(\d)\.(\d)/g, "$1,$2").replace(/;\s*/g, "; ").trim();
}

/**
 * An automatic formula in words, to be corrected in place («Поправить здесь»): a letter becomes its word when the row's size has the
 * same value (H → высота, L → лента in sewing, W → ширина…), every coefficient stays a number: «{H} × {e} + {L} × {p}» →
 * «=высота*12+лента*3». `line` — fabric / work / tape / hooks / rail…: the letters mean different things per line.
 */
export function fxToWords(fx: Fx, vars: FxVars, line = ""): string {
  const sewing = /work|tape/.test(line);
  const map = (name: string): RefName | null => {
    switch (name) {
      case "H": case "W": case "B": case "A": return name;
      case "L": return sewing ? "L" : line === "rail" || line === "bracket" ? "B" : null;
      case "M": return sewing ? "A" : line === "montage" ? "B" : null;
      case "C": return "W";
      case "n": return line === "fabric" || line === "tape" ? "n" : null;
      case "N": return line === "hooks" ? "n" : null;
      case "k": case "f": return line === "fabric" ? "k" : null;
      default: return null;
    }
  };
  const body = fx.t.replace(/\{(\w+)\}/g, (m, name: string) => {
    const v = fx.v[name];
    if (v === undefined) return m;
    const r = map(name);
    return r && vars[r] !== undefined && Math.abs(vars[r]! - v) < 1e-6 ? REF_WORDS[r].ru : fnum(v);
  });
  return editText(body);
}
