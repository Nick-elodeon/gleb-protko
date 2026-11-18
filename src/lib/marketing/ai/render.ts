/**
 * Защита ИИ-текстов (M3-12, critic P1-15, P1-16): the model never writes a number. It writes `{f:<fact_id>}` and the server puts the
 * value in. Rejected: any digit outside a reference, a number written in words (RU / LV / EN), an unknown or foreign fact id (facts
 * of a card are limited to its object), a money amount or an imperative («поднимите бюджет») that the card's proposal does not have,
 * and any link that is not internal. Percentages and deltas are facts computed by code, never by the model.
 */
export type Fact = { id: string; label: string; value: number | string; unit: "cents" | "count" | "pct" | "ratio" | "text" | "eur" | "date"; objectId?: string | null };
export type RenderResult = { ok: true; text: string } | { ok: false; issues: string[] };

const REF = /\{f:([a-z0-9_.-]{1,40})\}/gi;

export function formatFact(f: Fact): string {
  if (typeof f.value === "string") return f.value;
  const n = f.value;
  const num = (x: number, d = 0) => x.toLocaleString("ru-RU", { minimumFractionDigits: d, maximumFractionDigits: d }).replace(/ /g, " ");
  switch (f.unit) {
    case "cents": return `${num(n / 100, n % 100 === 0 ? 0 : 2)} €`;
    case "eur": return `${num(n, Number.isInteger(n) ? 0 : 2)} €`;
    case "pct": return `${num(n, Number.isInteger(n) ? 0 : 1)} %`;
    case "ratio": return num(n, 1);
    default: return num(n);
  }
}

// ---- numbers written in words (critic P1-15: «двадцать заявок» passed the digit check)
const RU = ["ноль", "один", "одна", "одно", "два", "две", "три", "четыре", "пять", "шесть", "семь", "восемь", "девять", "десять", "одиннадцать", "двенадцать", "тринадцать", "четырнадцать", "пятнадцать", "шестнадцать", "семнадцать", "восемнадцать", "девятнадцать", "двадцать", "тридцать", "сорок", "пятьдесят", "шестьдесят", "семьдесят", "восемьдесят", "девяносто", "сто", "двести", "триста", "четыреста", "пятьсот", "тысяча", "тысячи", "тысяч", "миллион", "полтора", "полторы", "половина", "вдвое", "втрое", "вчетверо", "дважды", "трижды", "десяток", "дюжина", "сотня"];
const RU_STEMS = ["двадцат", "тридцат", "сорок", "пятьдесят", "шестьдесят", "семьдесят", "восемьдесят", "девяност", "пятнадцат", "двенадцат", "одиннадцат", "тринадцат", "четырнадцат", "шестнадцат", "семнадцат", "восемнадцат", "девятнадцат", "десят", "тысяч", "сотн", "процент", "двух", "трёх", "трех", "четырёх", "четырех", "пяти", "шести", "семи", "восьми", "девяти"];
const LV = ["nulle", "viens", "viena", "divi", "divas", "trīs", "četri", "četras", "pieci", "piecas", "seši", "sešas", "septiņi", "astoņi", "deviņi", "desmit", "vienpadsmit", "divpadsmit", "divdesmit", "trīsdesmit", "četrdesmit", "piecdesmit", "simts", "simt", "tūkstotis", "tūkstoši", "pusotra", "divreiz", "trīsreiz", "procenti", "procentu"];
const EN = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fifteen", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety", "hundred", "thousand", "million", "twice", "thrice", "double", "triple", "half", "dozen", "percent"];
const WORD_SET = new Set([...RU, ...LV, ...EN]);

export function numberWords(text: string): string[] {
  const words = text.toLowerCase().replace(/ё/g, "е").split(/[^\p{L}-]+/u).filter(Boolean);
  const hits: string[] = [];
  for (const w of words) {
    if (WORD_SET.has(w) || WORD_SET.has(w.replace(/е/g, "ё"))) { hits.push(w); continue; }
    if (w.length >= 5 && RU_STEMS.some((s) => w.startsWith(s))) hits.push(w);
  }
  // «одна заявка» is a number; «одна из причин» is not worth a block: keep «один/одна/одно» only before a counted noun
  return hits.filter((w) => !["один", "одна", "одно", "one", "viens", "viena", "half", "половина"].includes(w) || /\b(?:один|одна|одно|one|viens|viena)\s+(?:заявк|запис|клик|день|евро|€|lead|click|day|euro|pieteikum|klikšķ|dien)/iu.test(text));
}

// ---- imperatives about money / cabinet actions that the proposal does not contain
const IMPERATIVES: [RegExp, string][] = [
  [/(?:поднимите|повысьте|увеличьте|удвойте|добавьте бюджет|increase|raise|double|palieliniet|paceliet)/iu, "budget_up"],
  [/(?:снизьте|уменьшите|урежьте|сократите|decrease|reduce|cut|samaziniet)/iu, "budget_down"],
  [/(?:выключите|отключите|остановите|поставьте на паузу|pause|stop|apturiet|izslēdziet)/iu, "pause"],
  [/(?:включите|запустите|возобновите|resume|enable|launch|ieslēdziet|palaidiet)/iu, "resume"],
];
const MONEY = /(?:€|eur\b|евро|euro|eiro)/iu;
const LINK = /(?:https?:\/\/|www\.|\b[a-z0-9-]+\.(?:com|lv|ru|net|org|io|app|me|site|xyz|info)\b)/iu;

/** Is a link internal (a path of this panel)? */
export const internalOnly = (text: string) => !LINK.test(text);
/** Chat answers: strip every external link (critic P1-16 сценарий 1). */
export const stripExternalLinks = (text: string) => text.replace(/https?:\/\/\S+|www\.\S+/giu, "[ссылка удалена]");

export function proposalVerbs(proposal: { kind?: string; action?: string } | null | undefined): Set<string> {
  const out = new Set<string>();
  const k = proposal?.kind;
  const a = (proposal?.action ?? "").toLowerCase();
  if (k === "pause" || /выключ|пауз/.test(a)) out.add("pause");
  if (k === "budget" && /сниз|уменьш|cut/.test(a)) out.add("budget_down");
  if (k === "budget" && /подн|увелич|rais/.test(a)) out.add("budget_up");
  if (/включ|resume/.test(a)) out.add("resume");
  return out;
}

/** Render a model text with fact references; reject what the model must not write. */
export function renderWithFacts(template: string, facts: Fact[], o: { proposal?: { kind?: string; action?: string } | null; maxLen?: number } = {}): RenderResult {
  const issues: string[] = [];
  const byId = new Map(facts.map((f) => [f.id, f]));
  const used = new Set<string>();
  const outside = template.replace(REF, (_m, id: string) => { used.add(id); return " "; });
  for (const id of used) if (!byId.has(id)) issues.push(`Ссылка на неизвестный факт {f:${id}}`);
  if (/\d/.test(outside)) issues.push("Число написано моделью, а не взято из фактов");
  const words = numberWords(outside);
  if (words.length) issues.push(`Число словами: ${words.slice(0, 3).join(", ")}`);
  if (MONEY.test(outside)) issues.push("Денежная сумма вне фактов");
  if (LINK.test(template)) issues.push("Ссылка в тексте (разрешены только внутренние)");
  const allowed = proposalVerbs(o.proposal);
  for (const [re, verb] of IMPERATIVES) if (re.test(outside) && !allowed.has(verb)) issues.push(`Совет «${verb}», которого нет в предложении карточки`);
  if (template.length > (o.maxLen ?? 600)) issues.push("Слишком длинный текст");
  if (issues.length) return { ok: false, issues };
  const text = template.replace(REF, (_m, id: string) => formatFact(byId.get(id)!)).replace(/\s+/g, " ").trim();
  return { ok: true, text };
}
