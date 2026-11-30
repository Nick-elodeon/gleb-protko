/**
 * PII masking / tokenization (privacy R3). Before a model call: e-mail, phones (LV/EU/RU), IBAN, card numbers,
 * Latvian street addresses, @handles and known names → `[EMAIL_1]`, `[PHONE_1]`, `[IBAN_1]`, `[CARD_1]`, `[ADDR_1]`,
 * `[HANDLE_1]`, `[PERSON_1]`. The token map lives only in memory of the run; detokenization happens on the server and
 * only for fields an agent declares (message drafts).
 */
export type TokenKind = "EMAIL" | "PHONE" | "IBAN" | "CARD" | "ADDR" | "HANDLE" | "PERSON";

export class Masker {
  /** token → original */
  readonly map = new Map<string, string>();
  private byValue = new Map<string, string>();
  private counters: Record<TokenKind, number> = { EMAIL: 0, PHONE: 0, IBAN: 0, CARD: 0, ADDR: 0, HANDLE: 0, PERSON: 0 };
  count = 0;
  private names: RegExp | null;

  /** Normalised public values that are never masked (the brand's own phone, address, handle: published on its profile). */
  private keep: Set<string>;

  constructor(names: string[] = [], keep: string[] = []) {
    const parts = [...new Set(names.flatMap(nameVariants))].sort((a, b) => b.length - a.length).map(escapeRe);
    this.names = parts.length ? new RegExp(`(?<![\\p{L}\\p{N}])(${parts.join("|")})(?![\\p{L}\\p{N}])`, "giu") : null;
    this.keep = new Set(keep.map(normPublic).filter((v) => v.length >= 4));
  }

  private token(kind: TokenKind, value: string): string {
    const n = normPublic(value);
    if ([...this.keep].some((k) => k === n || (n.length >= 8 && (k.startsWith(n) || n.startsWith(k))))) return value;
    const norm = `${kind}:${value.toLowerCase().replace(/\s+/g, "")}`;
    const hit = this.byValue.get(norm);
    this.count++;
    if (hit) return hit;
    const t = `[${kind}_${++this.counters[kind]}]`;
    this.map.set(t, value);
    this.byValue.set(norm, t);
    return t;
  }

  text(s: string): string {
    let out = s;
    out = out.replace(EMAIL_RE, (m) => this.token("EMAIL", m));
    out = out.replace(IBAN_RE, (m) => this.token("IBAN", m));
    out = out.replace(CARD_RE, (m) => (luhn(m) ? this.token("CARD", m) : m));
    out = out.replace(PHONE_RE, (m) => (digits(m) >= 8 ? this.token("PHONE", m.trim()) : m));
    out = out.replace(ADDR_RE, (m) => this.token("ADDR", m));
    out = out.replace(HANDLE_RE, (m, pre: string, h: string) => `${pre}${this.token("HANDLE", h)}`);
    if (this.names) out = out.replace(this.names, (m) => this.token("PERSON", m));
    return out;
  }

  /** Deep-mask strings in a JSON-ish value (keys are kept). */
  value<T>(v: T): T {
    if (typeof v === "string") return this.text(v) as T;
    if (Array.isArray(v)) return v.map((x) => this.value(x)) as T;
    if (v && typeof v === "object" && !(v instanceof Date)) {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, this.value(x)])) as T;
    }
    return v;
  }

  detokenize(s: string): string {
    return s.replace(/\[(EMAIL|PHONE|IBAN|CARD|ADDR|HANDLE|PERSON)_\d+\]/g, (t) => this.map.get(t) ?? t);
  }
}

const EMAIL_RE = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/gu;
/** LV IBAN is LV + 2 digits + 4 letters + 13 chars; generic EU IBAN 15–34 chars, spaces allowed. */
const IBAN_RE = /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,4})?\b/g;
const CARD_RE = /\b(?:\d[ -]?){13,19}\b/g;
/**
 * Phones: international (+371 2…, 00371…, +7 (9xx)…, +44…), LV local 8 digits starting with 2/6 (spaces only — so that
 * dates like 2026-11-15 are not phones), RU 8 (9xx) xxx-xx-xx.
 */
const PHONE_RE = /(?<![\w+])(?:(?:\+|00)\d{1,3}[\s.-]?(?:\(?\d{1,4}\)?[\s.-]?){1,5}\d{2,4}|[26]\d(?: ?\d){6}|8[\s(-]*9\d{2}[\s)-]*\d{3}[\s-]?\d{2}[\s-]?\d{2})(?![\w-])/g;
const ADDR_RE = /[\p{Lu}][\p{L}.-]+(?:\s[\p{Lu}][\p{L}.-]+)?\s(?:iela|ielā|prospekts|prospektā|bulvāris|gatve|gatvē|šoseja|laukums|aleja|ул\.?|улица|проспект)\s?\d+[a-zA-Z]?(?:[-/ ]?(?:k-?|dz\.?\s?|dzīvoklis\s?)?\d+)?/gu;
const HANDLE_RE = /(^|[\s(,;:])(@[A-Za-z0-9_.]{3,30})(?![\w@])/g;

/** Compare public values loosely: case, spaces, dashes and a leading "+" / "@" do not matter. */
function normPublic(s: string) {
  return s.toLowerCase().replace(/[\s.()+@-]/gu, "");
}

/** Phones, e-mails, addresses and @handles found in a public text (the brand kit), to keep them unmasked. */
export function publicValuesIn(text: string): string[] {
  return [...text.matchAll(PHONE_RE), ...text.matchAll(EMAIL_RE), ...text.matchAll(ADDR_RE)].map((m) => m[0].trim())
    .concat([...text.matchAll(HANDLE_RE)].map((m) => m[2]));
}

function digits(s: string) {
  return s.replace(/\D/g, "").length;
}
function luhn(s: string) {
  const d = s.replace(/\D/g, "");
  if (d.length < 13 || d.length > 19) return false;
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let n = Number(d[d.length - 1 - i]);
    if (i % 2 === 1) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
  }
  return sum % 10 === 0;
}
function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
/** «Анна Петрова» → [«Анна Петрова», «Петрова», «Анна»] (parts of ≥3 letters). */
function nameVariants(n: string): string[] {
  const full = n.trim().replace(/\s+/g, " ");
  if (full.length < 2) return [];
  const parts = full.split(" ").filter((p) => p.length >= 3);
  return [full, ...parts];
}

/** Does a string still contain anything that looks like contact PII? (used by tests and the copy-for-AI text). */
export function looksLikePii(s: string): boolean {
  EMAIL_RE.lastIndex = 0;
  if (new RegExp(EMAIL_RE.source, "u").test(s)) return true;
  const phones = s.match(new RegExp(PHONE_RE.source, "g")) ?? [];
  if (phones.some((p) => digits(p) >= 8)) return true;
  if (new RegExp(IBAN_RE.source).test(s)) return true;
  return (s.match(new RegExp(CARD_RE.source, "g")) ?? []).some(luhn);
}
