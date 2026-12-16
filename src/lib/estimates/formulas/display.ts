/**
 * A registry formula as people read it (pure: browser and server): the words with spaces in RU («ширина рулона»), the operators as
 * × ÷, and as an automatic cell formula (Fx) with the numbers of the place it was used in.
 */
import { prettyFormula, refOf, REF_WORDS, type EvalVars, type Fx } from "../formula";
import { CTX_WORDS, ctxOf, phraseWords } from "../formula-ctx";

const ID = /[\p{L}_][\p{L}\p{M}_\d]*(\s*\()?/gu;

/** «округлить_вверх(ширина*сборка+припуск*окна;0,1)» → «округлить_вверх(ширина × сборка + припуск × окна; 0.1)» with RU words. */
export function wordsFormula(text: string, lang: "ru" | "lv" = "ru"): string {
  const s = prettyFormula(phraseWords(text)).replace(/\s*;\s*/g, "; ").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")");
  return s.replace(ID, (m: string, call?: string) => {
    if (call) return m;
    const r = refOf(m);
    if (r) return lang === "lv" ? REF_WORDS[r].lv : REF_WORDS[r].ru;
    const c = ctxOf(m);
    return c ? (lang === "lv" ? CTX_WORDS[c].lv : CTX_WORDS[c].ru).replace(/_/g, " ") : m;
  }).replace(/\s+/g, " ").trim();
}

/** The formula as an automatic cell formula: each word with a value becomes `{key}` (renderFx shows its number). */
export function fxOfFormula(text: string, vars: EvalVars, eur?: boolean): Fx {
  const v: Record<string, number> = {};
  const t = prettyFormula(phraseWords(text)).replace(/\s*;\s*/g, "; ").replace(ID, (m: string, call?: string) => {
    if (call) return m;
    const key = refOf(m) ?? ctxOf(m);
    const val = key ? (vars as Record<string, number | undefined>)[key] : undefined;
    if (!key || val === undefined) return m;
    v[key] = val;
    return `{${key}}`;
  });
  return { t, v, ...(eur ? { unit: "eur" as const } : {}) };
}
