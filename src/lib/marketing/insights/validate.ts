/**
 * Checks the model answer of the analysis (pure). The explaining texts («почему», summary, parameter notes) may contain a number only
 * as a reference `{f:id}` to a fact (the server substitutes the value); no link anywhere; no unknown fact id. The test parameters of a
 * hypothesis (days, budget) are typed fields. Nothing here can touch a cabinet: the output is text for a person.
 */
import { formatFact, numberWordValues, type Fact } from "../ai/render";
import { AnalysisOutput, PARAM_KEYS, type InsightFact, type ParamKey } from "./types";

const REF = /\{f:([a-z0-9_.-]{1,40})\}/gi;
const LINK = /(?:https?:\/\/|www\.|\b[a-z0-9-]+\.(?:com|lv|ru|net|org|io|app|me|site|xyz|info)\b)/iu;

type Mode = "strict" | "free";

/** Canonical form of a number for comparison: «1,50» / «1.5» → «1.5». */
const canon = (x: number) => String(Math.round(x * 100) / 100);
/**
 * Every value the facts have, as a person would write it: the raw value and the shown value (cents → euros, rounded as `formatFact` rounds).
 * A number outside a `{f:id}` reference passes only when it is one of these: a REAL number of the facts, never an invented one.
 */
export function factValues(facts: Iterable<InsightFact>, only?: InsightFact["unit"][]): Set<string> {
  const out = new Set<string>();
  for (const f of facts) {
    if (typeof f.value !== "number" || !Number.isFinite(f.value)) continue;
    if (only && !only.includes(f.unit)) continue;
    const shown = f.unit === "cents" ? f.value / 100 : f.value;
    for (const v of [f.value, shown, Math.round(shown), Math.round(shown * 10) / 10, Math.abs(shown), Math.round(Math.abs(shown))]) out.add(canon(v));
  }
  return out;
}
const digitNumbers = (text: string) => (text.replace(/(\d)[\s\u00a0\u202f](?=\d{3}\b)/g, "$1").match(/\d+(?:[.,]\d+)?/g) ?? []).map((x) => canon(Number(x.replace(",", "."))));

type Known = { any: Set<string>; counts: Set<string> };
const knownOf = (facts: Iterable<InsightFact>): Known => { const list = [...facts]; return { any: factValues(list), counts: factValues(list, ["count"]) }; };

function renderText(t: string, facts: Map<string, InsightFact>, mode: Mode, where: string, issues: string[], known: Known = knownOf(facts.values())): string {
  const outside = t.replace(REF, " ");
  for (const m of t.matchAll(REF)) if (!facts.has(m[1])) issues.push(`${where}: неизвестный факт {f:${m[1]}}`);
  if (LINK.test(t)) issues.push(`${where}: ссылка в тексте`);
  if (mode === "strict") {
    // a number outside a reference is allowed only when its value IS a fact; an invented number is still rejected. Words count things («две кампании»,
    // «ноль заявок»), so a number in words must be the value of a COUNT fact: «двадцать заявок» does not pass because the price of a lead is 20 €.
    if (digitNumbers(outside).some((n) => !known.any.has(n))) issues.push(`${where}: число написано моделью, а не взято из фактов`);
    const w = numberWordValues(outside).filter((x) => x.value == null || !known.counts.has(canon(x.value)));
    if (w.length) issues.push(`${where}: число словами (${w.slice(0, 2).map((x) => x.words).join(", ")})`);
  }
  return t.replace(REF, (_m, id: string) => { const f = facts.get(id); return f ? formatFact(f as Fact) : ""; }).replace(/\s+/g, " ").trim();
}

export type Validated = { ok: true; out: AnalysisOutput } | { ok: false; issues: string[] };

export function validateOutput(raw: unknown, factList: InsightFact[]): Validated {
  const parsed = AnalysisOutput.safeParse(raw);
  if (!parsed.success) return { ok: false, issues: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`) };
  const facts = new Map(factList.map((f) => [f.id, f])), issues: string[] = [];
  const known = knownOf(factList);
  const render = (t: string, f: Map<string, InsightFact>, mode: Mode, where: string, iss: string[]) => renderText(t, f, mode, where, iss, known);
  const o = parsed.data;
  const seen = new Set<ParamKey>();
  const out: AnalysisOutput = {
    summary: render(o.summary, facts, "strict", "summary", issues),
    params: o.params.filter((p) => (PARAM_KEYS as readonly string[]).includes(p.key) && !seen.has(p.key) && !!seen.add(p.key)).map((p) => ({ ...p, comment: render(p.comment, facts, "strict", `params.${p.key}`, issues) })),
    ideas: o.ideas.map((x, i) => ({ ...x, title: render(x.title, facts, "free", `ideas.${i}.title`, issues), why: render(x.why, facts, "strict", `ideas.${i}.why`, issues), what: render(x.what, facts, "free", `ideas.${i}.what`, issues) })),
    hypotheses: o.hypotheses.map((x, i) => ({
      ...x,
      title: render(x.title, facts, "free", `hypotheses.${i}.title`, issues), hypothesis: render(x.hypothesis, facts, "free", `hypotheses.${i}.hypothesis`, issues),
      why: render(x.why, facts, "strict", `hypotheses.${i}.why`, issues), howToTest: render(x.howToTest, facts, "free", `hypotheses.${i}.howToTest`, issues),
      metric: render(x.metric, facts, "free", `hypotheses.${i}.metric`, issues), expectedEffect: render(x.expectedEffect, facts, "free", `hypotheses.${i}.expectedEffect`, issues),
    })),
  };
  return issues.length ? { ok: false, issues: issues.slice(0, 8) } : { ok: true, out };
}
