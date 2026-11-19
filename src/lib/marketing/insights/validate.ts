/**
 * Checks the model answer of the analysis (pure). The explaining texts («почему», summary, parameter notes) may contain a number only
 * as a reference `{f:id}` to a fact (the server substitutes the value); no link anywhere; no unknown fact id. The test parameters of a
 * hypothesis (days, budget) are typed fields. Nothing here can touch a cabinet: the output is text for a person.
 */
import { formatFact, numberWords, type Fact } from "../ai/render";
import { AnalysisOutput, PARAM_KEYS, type InsightFact, type ParamKey } from "./types";

const REF = /\{f:([a-z0-9_.-]{1,40})\}/gi;
const LINK = /(?:https?:\/\/|www\.|\b[a-z0-9-]+\.(?:com|lv|ru|net|org|io|app|me|site|xyz|info)\b)/iu;

type Mode = "strict" | "free";
function render(t: string, facts: Map<string, InsightFact>, mode: Mode, where: string, issues: string[]): string {
  const outside = t.replace(REF, " ");
  for (const m of t.matchAll(REF)) if (!facts.has(m[1])) issues.push(`${where}: неизвестный факт {f:${m[1]}}`);
  if (LINK.test(t)) issues.push(`${where}: ссылка в тексте`);
  if (mode === "strict") {
    if (/\d/.test(outside)) issues.push(`${where}: число написано моделью, а не взято из фактов`);
    const w = numberWords(outside); if (w.length) issues.push(`${where}: число словами (${w.slice(0, 2).join(", ")})`);
  }
  return t.replace(REF, (_m, id: string) => { const f = facts.get(id); return f ? formatFact(f as Fact) : ""; }).replace(/\s+/g, " ").trim();
}

export type Validated = { ok: true; out: AnalysisOutput } | { ok: false; issues: string[] };

export function validateOutput(raw: unknown, factList: InsightFact[]): Validated {
  const parsed = AnalysisOutput.safeParse(raw);
  if (!parsed.success) return { ok: false, issues: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`) };
  const facts = new Map(factList.map((f) => [f.id, f])), issues: string[] = [];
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
