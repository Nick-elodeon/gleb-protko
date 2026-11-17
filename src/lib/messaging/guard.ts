/**
 * Validator of a client reply written by a model (package 5A, ROADMAP «ни одной цены вне каталога»).
 * Pure: no database. The corpus is what the business itself wrote down — the catalog (`price_items`, services, passes) and the
 * knowledge base. Everything the draft says about money, terms and promises must come from that corpus; otherwise the check
 * rejects the draft and the caller retries once with the reasons.
 */

export type CatalogLine = { id?: string; name: string; unit?: string; price: number | null; group?: string; durationMin?: number | null };
export type KnowledgeLine = { title: string; content: string };
export type Corpus = { catalog: CatalogLine[]; knowledge: KnowledgeLine[]; extra?: string[] };

/** Normalise «1 250,50», «1250.5», «12» to a canonical number string. */
export function normNumber(s: string): string {
  const n = Number(s.replace(/[\s  ]/g, "").replace(",", "."));
  return Number.isFinite(n) ? String(Math.round(n * 100) / 100) : s;
}

const NUM = String.raw`\d{1,3}(?:[\s  ]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?`;
const CUR = String.raw`(?:€|eur(?!\p{L})|euro(?!\p{L})|евро|евр(?!\p{L}))`;
const MONEY_AFTER = new RegExp(String.raw`(${NUM})\s*${CUR}`, "giu");
const MONEY_BEFORE = new RegExp(String.raw`${CUR}\s*(${NUM})`, "giu");
const PRICE_WORD = new RegExp(String.raw`(?:цена|стоимость|стоит|стоят|cena|maksā|izmaksā|price|costs?)\D{0,12}(${NUM})`, "giu");
const TERM = new RegExp(String.raw`(${NUM})\s*(?:-|–)?\s*(дн(?:я|ей|и)?(?!\p{L})|день(?!\p{L})|сут(?:ок|ки)?(?!\p{L})|недел\p{L}*|рабоч\p{L}*|час(?:а|ов)?(?!\p{L})|мин(?:ут\p{L}*)?(?!\p{L})|dien(?:as|u|a)?(?!\p{L})|nedēļ\p{L}*|stund\p{L}*|minūt\p{L}*|days?(?!\p{L})|weeks?(?!\p{L})|hours?(?!\p{L})|minutes?(?!\p{L})|mins?(?!\p{L}))`, "giu");

/** Amounts of money in a text (numbers next to a currency or a price word). */
export function moneyIn(text: string): string[] {
  const out = new Set<string>();
  for (const re of [MONEY_AFTER, MONEY_BEFORE, PRICE_WORD]) for (const m of text.matchAll(re)) out.add(normNumber(m[1]));
  return [...out];
}

/** «N + unit of time» in a text: [number, phrase]. */
export function termsIn(text: string): { n: string; phrase: string }[] {
  return [...text.matchAll(TERM)].map((m) => ({ n: normNumber(m[1]), phrase: m[0].trim() }));
}

/** Words that promise something. Each is allowed only if the corpus itself uses the same stem. */
const PROMISES: { re: RegExp; stem: RegExp; what: string }[] = [
  { re: /гарант/iu, stem: /гарант/iu, what: "гарантия" },
  { re: /garantij|garantē/iu, stem: /garantij|garantē/iu, what: "garantija" },
  { re: /\bguarant/iu, stem: /guarant/iu, what: "guarantee" },
  { re: /бесплатн|безвозмездн/iu, stem: /бесплатн|безвозмездн/iu, what: "бесплатно" },
  { re: /bezmaksas/iu, stem: /bezmaksas/iu, what: "bezmaksas" },
  { re: /\bfree\b|free of charge/iu, stem: /\bfree\b|free of charge/iu, what: "free" },
  { re: /скидк/iu, stem: /скидк/iu, what: "скидка" },
  { re: /atlaid/iu, stem: /atlaid/iu, what: "atlaide" },
  { re: /\bdiscount/iu, stem: /discount/iu, what: "discount" },
  { re: /акци[яией]|распродаж/iu, stem: /акци[яией]|распродаж/iu, what: "акция" },
  { re: /обещаем|обязуемся|точно в срок/iu, stem: /обещаем|обязуемся|точно в срок/iu, what: "обещание" },
  { re: /\bpromise|we will definitely/iu, stem: /promise|definitely/iu, what: "promise" },
  { re: /100\s?%|сто процентов/iu, stem: /100\s?%|сто процентов/iu, what: "100 %" },
  { re: /возврат (денег|средств)|refund|naudas atmaksa/iu, stem: /возврат (денег|средств)|refund|naudas atmaksa/iu, what: "возврат денег" },
];

const URL_RE = /https?:\/\/[^\s)]+|www\.[^\s)]+/giu;
const EMAIL_RE = /[\w.+-]+@[\w-]+\.[\w.-]+/giu;
const PHONE_RE = /\+\d[\d\s-]{7,}\d/gu;

export function corpusText(c: Corpus): string {
  return [
    ...c.catalog.map((l) => `${l.name} ${l.unit ?? ""} ${l.price ?? ""} ${l.durationMin ? `${l.durationMin} min` : ""}`),
    ...c.knowledge.map((k) => `${k.title}\n${k.content}`), ...(c.extra ?? []),
  ].join("\n");
}

/** Numbers that may appear as terms: those written in the corpus (knowledge, hours, durations of services). */
function corpusNumbers(c: Corpus): Set<string> {
  const s = new Set<string>();
  const text = corpusText(c);
  for (const m of text.matchAll(new RegExp(NUM, "gu"))) s.add(normNumber(m[0]));
  for (const l of c.catalog) { if (l.durationMin) { s.add(String(l.durationMin)); if (l.durationMin % 60 === 0) s.add(String(l.durationMin / 60)); } }
  return s;
}

/** Amounts that may appear: catalog prices and amounts written in the knowledge base. */
function corpusAmounts(c: Corpus): Set<string> {
  const s = new Set<string>();
  for (const l of c.catalog) if (l.price !== null && Number.isFinite(l.price)) s.add(normNumber(String(l.price)));
  const text = [...c.knowledge.map((k) => `${k.title}\n${k.content}`), ...(c.extra ?? [])].join("\n");
  for (const a of moneyIn(text)) s.add(a);
  // a bare number in the knowledge base next to «€» is covered above; also allow the plain number of a written price
  for (const m of text.matchAll(new RegExp(String.raw`(?:от|līdz|no|from)\s*(${NUM})`, "giu"))) s.add(normNumber(m[1]));
  return s;
}

/** Issues in a draft reply (empty list = the draft may go to a person). */
export function checkReply(reply: string, c: Corpus): string[] {
  const issues: string[] = [];
  const amounts = corpusAmounts(c);
  for (const a of moneyIn(reply)) if (!amounts.has(a)) issues.push(`Цена «${a} €» не из каталога и не из базы знаний`);
  const nums = corpusNumbers(c);
  for (const t of termsIn(reply)) if (!nums.has(t.n)) issues.push(`Срок или длительность «${t.phrase}» не названы в базе знаний или каталоге`);
  const corpus = corpusText(c);
  for (const p of PROMISES) if (p.re.test(reply) && !p.stem.test(corpus)) issues.push(`Обещание «${p.what}» нельзя давать: этого нет в базе знаний`);
  for (const [re, label] of [[URL_RE, "Ссылка"], [EMAIL_RE, "Почта"], [PHONE_RE, "Телефон"]] as const) {
    for (const m of reply.matchAll(re)) {
      const v = m[0].replace(/[.,;]+$/, "");
      if (!corpus.replace(/[\s-]/g, "").includes(v.replace(/[\s-]/g, ""))) issues.push(`${label} «${v}» не из базы знаний`);
    }
  }
  return [...new Set(issues)];
}
