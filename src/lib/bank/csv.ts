/**
 * Universal CSV statement importer: delimiter / encoding / header-row detection, column mapping by header NAME (so a changed
 * column order does not break it), built-in profiles for the usual Latvian banks (Swedbank, SEB, Luminor) and Revolut by their
 * commonly known headings, and saved user profiles. The person can correct every column in the wizard before importing.
 * Pure: bytes in, `ParsedStatement` out.
 */
import { UserError } from "../crm/errors";
import type { CsvMapping } from "../db/schema/bank";
import { parseMoney } from "../money";
import { assertTextFile, decodeBytes } from "./decode";
import { decimalToCents, isoToRigaDay } from "./camt";
import { MAX_LINES, type ParsedLine, type ParsedStatement } from "./types";

export const MAX_CSV_ROWS = 60_000;

/** Header normaliser: lower case, no diacritics, only letters/digits (Latin, Cyrillic) separated by single spaces. */
export function normHeader(h: string): string {
  return h.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9а-яё]+/g, " ").trim();
}

// ------------------------------------------------------------------ tokenizer

export function detectDelimiter(text: string): string {
  const lines: string[] = [];
  let cur = "", q = false;
  for (let i = 0; i < text.length && lines.length < 8; i++) {
    const c = text[i];
    if (c === '"') q = !q;
    if (!q && (c === "\n" || c === "\r")) { if (cur.trim()) lines.push(cur); cur = ""; if (c === "\r" && text[i + 1] === "\n") i++; continue; }
    cur += c;
  }
  if (cur.trim() && lines.length < 8) lines.push(cur);
  let best = ";", bestScore = 0;
  for (const d of [";", "\t", ",", "|"]) {
    const counts = lines.map((l) => { let n = 0, inq = false; for (const ch of l) { if (ch === '"') inq = !inq; else if (!inq && ch === d) n++; } return n; });
    const min = Math.min(...counts, Infinity);
    if (!Number.isFinite(min) || min === 0) continue;
    const score = min * 10 + (counts.every((c) => c === counts[0]) ? 5 : 0);
    if (score > bestScore) { best = d; bestScore = score; }
  }
  return best;
}

export function tokenizeCsv(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  const n = text.length;
  for (let i = 0; i < n; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c;
      continue;
    }
    if (c === '"' && cell === "") { q = true; continue; }
    if (c === delimiter) { row.push(cell); cell = ""; continue; }
    if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((x) => x.trim() !== "")) rows.push(row);
      row = [];
      if (rows.length > MAX_CSV_ROWS) throw new UserError(`В файле больше ${MAX_CSV_ROWS.toLocaleString("ru-RU")} строк. Скачайте выписку по частям.`, 422);
      continue;
    }
    cell += c;
  }
  if (q) throw new UserError("Файл повреждён: не закрыта кавычка в одной из строк. Скачайте выписку заново.", 422);
  row.push(cell);
  if (row.some((x) => x.trim() !== "")) rows.push(row);
  return rows;
}

// ------------------------------------------------------------------ profiles

type FieldKey = "date" | "valueDate" | "amount" | "credit" | "debit" | "direction" | "currency" | "counterparty" | "counterpartyIban" | "purpose" | "reference" | "bankRef" | "accountIban";

/** Header names (normalised) in order of preference. */
const ALIASES: Record<FieldKey, string[]> = {
  date: ["date completed utc", "completed date", "datums", "date", "booking date", "posting date", "transaction date", "maksajuma datums", "operacijas datums", "date started utc", "started date", "дата операции", "дата"],
  valueDate: ["valeutas datums", "valeuras datums", "value date", "дата валютирования"],
  amount: ["summa", "amount", "summa eur", "amount eur", "operacijas summa", "сумма"],
  credit: ["kredits", "credit", "kredita summa", "ienakosie", "ienakosa summa", "paid in", "money in", "income", "приход"],
  debit: ["debets", "debit", "debeta summa", "izejosie", "izejosa summa", "paid out", "money out", "expense", "расход"],
  direction: ["debets kredits", "d k", "dc", "cr dr", "debit credit", "credit debit", "dk", "tips d k", "d c"],
  currency: ["valuta", "currency", "payment currency", "ccy", "валюта"],
  counterparty: ["sanemejs maksatajs", "maksatajs sanemejs", "sanemeja maksataja nosaukums", "maksataja sanemeja nosaukums", "sanemeja nosaukums", "maksataja nosaukums", "sanemejs", "maksatajs", "beneficiary payer", "counterparty", "beneficiary", "payer", "nosaukums", "kontrahents", "получатель плательщик", "получатель", "плательщик", "контрагент"],
  counterpartyIban: ["sanemeja maksataja konts", "maksataja sanemeja konts", "sanemeja konts", "maksataja konts", "beneficiary iban", "counterparty account", "counterparty iban", "iban", "счет контрагента"],
  purpose: ["informacija sanemejam", "maksajuma merkis", "maksajuma detalas", "maksajuma informacija", "maksajuma apraksts", "payment details", "details", "description", "purpose", "remittance information", "paskaidrojums", "informacija", "message", "note", "назначение платежа", "назначение", "описание"],
  reference: ["maksajuma references numurs", "references numurs", "atsauces numurs", "atsauce", "reference number", "reference", "references nr", "reference no", "ref", "end to end id", "референс"],
  bankRef: ["arhiva kods", "arhiva numurs", "ieraksta numurs", "darijuma numurs", "operacijas numurs", "transaction id", "unique id", "bank reference", "id"],
  accountIban: ["klienta konts", "konta numurs", "konts", "account number", "account", "own account", "iban konts", "счет"],
};

export type ProfileDef = {
  key: string; label: string;
  /** Normalised headers that identify the bank's export (score = how many are present). */
  signature: string[];
  /** Per-field header names that win over the generic aliases. */
  prefer?: Partial<Record<FieldKey, string[]>>;
  onlyRows?: { column: string; values: string[] };
  decimal?: "," | ".";
};

export const BUILTIN_PROFILES: ProfileDef[] = [
  { key: "swedbank", label: "Swedbank (Латвия)", signature: ["klienta konts", "ieraksta tips", "datums", "debets kredits", "arhiva kods", "summa", "valuta"],
    prefer: { counterparty: ["sanemejs maksatajs"], purpose: ["informacija sanemejam"], reference: ["maksajuma references numurs"] }, onlyRows: { column: "Ieraksta tips", values: ["20"] } },
  { key: "seb", label: "SEB banka", signature: ["datums", "summa", "valuta", "sanemeja maksataja nosaukums", "maksajuma merkis", "atsauces numurs", "debets kredits"],
    prefer: { counterparty: ["sanemeja maksataja nosaukums", "maksataja sanemeja nosaukums"], purpose: ["maksajuma merkis"], reference: ["atsauces numurs"] } },
  { key: "luminor", label: "Luminor", signature: ["datums", "maksatajs sanemejs", "konts", "maksajuma detalas", "summa", "valuta", "references numurs"],
    prefer: { counterparty: ["maksatajs sanemejs"], purpose: ["maksajuma detalas"], reference: ["references numurs"] } },
  { key: "revolut", label: "Revolut", signature: ["type", "description", "amount", "currency", "state", "completed date", "date completed utc", "payer", "reference", "balance"],
    prefer: { date: ["date completed utc", "completed date", "date started utc", "started date"], counterparty: ["payer", "beneficiary"], purpose: ["description"], reference: ["reference"], bankRef: ["id"] }, decimal: "." },
  { key: "generic", label: "Универсальный (по названиям колонок)", signature: [] },
];

export type SavedProfile = { id?: string; name: string; mapping: CsvMapping };

function findHeader(headers: string[], names: string[]): string | undefined {
  const norm = headers.map(normHeader);
  for (const n of names) { const i = norm.indexOf(n); if (i >= 0) return headers[i]; }
  return undefined;
}

/** Resolve a built-in profile (or the generic aliases) against the real headers into a concrete column mapping. */
export function resolveProfile(def: ProfileDef, headers: string[]): CsvMapping {
  const pick = (f: FieldKey) => findHeader(headers, [...(def.prefer?.[f] ?? []), ...ALIASES[f]]);
  const used = new Set<string>();
  const take = (f: FieldKey): string | undefined => { const h = pick(f); if (h && !used.has(h + f)) { used.add(h + f); return h; } return undefined; };
  const m: CsvMapping = { date: take("date") ?? "" };
  const set = <K extends keyof CsvMapping>(k: K, v: CsvMapping[K] | undefined) => { if (v !== undefined && v !== "") m[k] = v; };
  set("valueDate", (() => { const h = pick("valueDate"); return h && h !== m.date ? h : undefined; })());
  const amount = take("amount"), credit = take("credit"), debit = take("debit"), direction = take("direction");
  set("amount", amount); set("credit", credit); set("debit", debit); set("direction", direction);
  set("currency", take("currency"));
  const cp = take("counterparty"); set("counterparty", cp);
  const ci = pick("counterpartyIban"); set("counterpartyIban", ci);
  const pu = pick("purpose"); if (pu && pu !== cp) m.purpose = [pu];
  const rf = pick("reference"); if (rf && rf !== pu) set("reference", rf);
  set("bankRef", pick("bankRef"));
  const own = pick("accountIban"); if (own && own !== ci && own !== cp) set("accountIban", own);
  if (def.onlyRows && headers.some((h) => normHeader(h) === normHeader(def.onlyRows!.column))) m.onlyRows = { ...def.onlyRows, column: headers.find((h) => normHeader(h) === normHeader(def.onlyRows!.column))! };
  if (def.key === "revolut" && headers.some((h) => normHeader(h) === "state")) m.onlyRows = { column: headers.find((h) => normHeader(h) === "state")!, values: ["completed"] };
  if (def.decimal) m.decimal = def.decimal;
  return m;
}

const hits = (def: ProfileDef, headers: string[]) => { const n = new Set(headers.map(normHeader)); return def.signature.filter((s) => n.has(s)).length; };

// ------------------------------------------------------------------ analysis (wizard step 1)

export type CsvAnalysis = {
  encoding: string; delimiter: string; headerRow: number; headers: string[]; sample: string[][]; rowCount: number;
  /** Chosen profile: built-in key, a saved profile's name, or null. */
  profile: string | null; profileLabel: string; mapping: CsvMapping; missing: string[];
};

function headerScore(row: string[]): number {
  const names = new Set(row.map(normHeader));
  let s = 0;
  for (const list of Object.values(ALIASES)) if (list.some((a) => names.has(a))) s++;
  return s;
}

export function missingFields(m: CsvMapping): string[] {
  const out: string[] = [];
  if (!m.date) out.push("дата");
  if (!m.amount && !(m.credit || m.debit)) out.push("сумма (или колонки «приход» и «расход»)");
  return out;
}

export function readCsv(buf: Buffer, delimiterOverride?: string): { text: string; encoding: string; delimiter: string; rows: string[][]; headerRow: number } {
  assertTextFile(buf);
  const { text, encoding } = decodeBytes(buf);
  const delimiter = delimiterOverride || detectDelimiter(text);
  let rows = tokenizeCsv(text, delimiter);
  if (rows.length && rows[0].length === 1 && /^sep=/i.test(rows[0][0].trim())) rows = rows.slice(1); // Excel hint line
  if (rows.length < 2) throw new UserError("В файле нет строк с операциями: нужна строка заголовков и хотя бы одна операция.", 422);
  let headerRow = 0, best = headerScore(rows[0]);
  for (let i = 1; i < Math.min(rows.length - 1, 30); i++) { const s = headerScore(rows[i]); if (s > best) { best = s; headerRow = i; } }
  return { text, encoding, delimiter, rows, headerRow };
}

export function analyzeCsv(buf: Buffer, saved: SavedProfile[] = [], delimiterOverride?: string): CsvAnalysis {
  const { encoding, delimiter, rows, headerRow } = readCsv(buf, delimiterOverride);
  const headers = rows[headerRow].map((h) => h.trim());
  const body = rows.slice(headerRow + 1);
  // saved profiles win when every column they name is present
  for (const p of saved) {
    const cols = [p.mapping.date, p.mapping.amount, p.mapping.credit, p.mapping.debit, p.mapping.direction, p.mapping.counterparty, ...(p.mapping.purpose ?? [])].filter(Boolean) as string[];
    if (cols.length && cols.every((c) => headers.some((h) => normHeader(h) === normHeader(c)))) {
      const mapping = { ...p.mapping, delimiter };
      return { encoding, delimiter, headerRow, headers, sample: body.slice(0, 5), rowCount: body.length, profile: p.name, profileLabel: `Сохранённый: ${p.name}`, mapping, missing: missingFields(mapping) };
    }
  }
  let def = BUILTIN_PROFILES[BUILTIN_PROFILES.length - 1], top = 0;
  for (const d of BUILTIN_PROFILES) { const h = hits(d, headers); if (h >= 3 && h > top) { def = d; top = h; } }
  const mapping = { ...resolveProfile(def, headers), delimiter };
  return { encoding, delimiter, headerRow, headers, sample: body.slice(0, 5), rowCount: body.length, profile: def.key, profileLabel: def.label, mapping, missing: missingFields(mapping) };
}

// ------------------------------------------------------------------ cell parsers

const DEBIT = new Set(["d", "dr", "dbit", "debit", "debets", "debeta", "izejosais", "izejosie", "izejoss", "расход", "списание", "-", "out"]);
const CREDIT = new Set(["k", "c", "cr", "crdt", "credit", "kredits", "kredita", "ienakosais", "ienakosie", "ienakoss", "приход", "зачисление", "+", "in"]);

function utcToRiga(day: string, time: string): string {
  const [h, mi, sec = "00"] = time.split(":");
  return isoToRigaDay(`${day}T${h.padStart(2, "0")}:${mi}:${sec}Z`) ?? day;
}

export function parseBankDate(raw: string, fmt: CsvMapping["dateFormat"] = "auto", utc = false): string | null {
  const s = raw.trim();
  if (!s) return null;
  const ok = (y: number, m: number, d: number) => {
    if (m < 1 || m > 12 || d < 1 || d > 31) return null;
    const p = new Date(Date.UTC(y, m - 1, d));
    return p.getUTCMonth() === m - 1 && y >= 1990 && y <= 2100 ? `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` : null;
  };
  let m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2})?))?/.exec(s);
  if (m) {
    const day = ok(+m[1], +m[2], +m[3]);
    if (day && utc && m[4]) return utcToRiga(day, m[4]);
    return day;
  }
  m = /^(\d{8})$/.exec(s);
  if (m) return ok(+s.slice(0, 4), +s.slice(4, 6), +s.slice(6, 8));
  m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})(?:[ T](\d{1,2}:\d{2}(?::\d{2})?))?/.exec(s);
  if (m) {
    const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    let a = +m[1], b = +m[2];
    if (fmt === "mdy") [a, b] = [b, a];
    const day = ok(y, b, a);
    if (day && utc && m[4]) return utcToRiga(day, m[4]);
    return day;
  }
  return null;
}

export function parseAmount(raw: string, decimal: CsvMapping["decimal"] = "auto"): number | null {
  let s = raw.trim().replace(/[\s  ]/g, "").replace(/[€$£]|eur|usd/gi, "");
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (s.endsWith("-")) { neg = true; s = s.slice(0, -1); }
  if (s.startsWith("−")) s = "-" + s.slice(1);
  if (decimal === "." || decimal === ",") {
    const other = decimal === "." ? "," : ".";
    s = s.split(other).join("").replace(decimal, ".");
    const c = /^[+-]?\d+(\.\d+)?$/.test(s) ? decimalToCents(s.replace(/^\+/, "")) : null;
    return c === null ? null : neg ? -c : c;
  }
  const c = parseMoney(s);
  return c === null ? null : neg ? -c : c;
}

// ------------------------------------------------------------------ parse with a mapping

export function parseCsv(buf: Buffer, mapping: CsvMapping, profileName: string | null = null): ParsedStatement {
  const miss = missingFields(mapping);
  if (miss.length) throw new UserError(`Не указано, в какой колонке: ${miss.join(", ")}. Выберите колонки в мастере и повторите.`, 422);
  const { rows, headerRow, delimiter: _d } = readCsv(buf, mapping.delimiter);
  void _d;
  const headers = rows[headerRow].map((h) => h.trim());
  const norm = headers.map(normHeader);
  const idx = (name: string | undefined, what: string, required = false): number => {
    if (!name) return -1;
    const i = norm.indexOf(normHeader(name));
    if (i < 0 && required) throw new UserError(`Колонка «${name}» (${what}) не найдена в файле. Заголовки файла: ${headers.slice(0, 12).join(", ")}.`, 422);
    return i;
  };
  const iDate = idx(mapping.date, "дата", true), iVal = idx(mapping.valueDate, "дата валютирования"), iAmt = idx(mapping.amount, "сумма", !!mapping.amount && !mapping.credit && !mapping.debit);
  const iCr = idx(mapping.credit, "приход"), iDb = idx(mapping.debit, "расход"), iDir = idx(mapping.direction, "дебет/кредит"), iCcy = idx(mapping.currency, "валюта");
  const iCp = idx(mapping.counterparty, "контрагент"), iCpIban = idx(mapping.counterpartyIban, "счёт контрагента"), iRef = idx(mapping.reference, "референс"), iBank = idx(mapping.bankRef, "номер операции"), iAcc = idx(mapping.accountIban, "счёт");
  const iPur = (mapping.purpose ?? []).map((p) => idx(p, "назначение")).filter((i) => i >= 0);
  const filt = mapping.onlyRows ? { i: idx(mapping.onlyRows.column, "фильтр строк"), values: mapping.onlyRows.values.map(normHeader) } : null;
  const utc = /utc/.test(norm[iDate] ?? "");
  const cell = (r: string[], i: number) => (i >= 0 ? (r[i] ?? "").trim() : "");

  const out: ParsedStatement = { format: "csv", accountIban: "", currency: "EUR", periodFrom: null, periodTo: null, openingCents: null, closingCents: null, lines: [], skipped: 0, warnings: [] };
  const problems: string[] = [];
  let bad = 0;
  const body = rows.slice(headerRow + 1);
  body.forEach((r, k) => {
    const lineNo = headerRow + 2 + k;
    if (filt && filt.i >= 0 && !filt.values.includes(normHeader(cell(r, filt.i)))) { out.skipped++; return; }
    const day = parseBankDate(cell(r, iDate), mapping.dateFormat, utc);
    let cents: number | null = null;
    if (iCr >= 0 || iDb >= 0) {
      const cr = cell(r, iCr) ? parseAmount(cell(r, iCr), mapping.decimal) : 0, db = cell(r, iDb) ? parseAmount(cell(r, iDb), mapping.decimal) : 0;
      cents = cr === null || db === null ? null : Math.abs(cr) - Math.abs(db);
    } else {
      const a = parseAmount(cell(r, iAmt), mapping.decimal);
      if (a !== null && iDir >= 0) {
        const d = normHeader(cell(r, iDir));
        if (DEBIT.has(d)) cents = -Math.abs(a); else if (CREDIT.has(d)) cents = Math.abs(a); else cents = a;
      } else cents = a;
    }
    if (!day || cents === null) {
      if (!day && cents === null && r.every((c) => !c.trim())) return;
      bad++; if (problems.length < 5) problems.push(`строка ${lineNo}: ${!day ? "не распознана дата «" + cell(r, iDate).slice(0, 20) + "»" : "не распознана сумма «" + (cell(r, iAmt) || cell(r, iCr) || cell(r, iDb)).slice(0, 20) + "»"}`);
      return;
    }
    if (cents === 0) { out.skipped++; return; }
    const line: ParsedLine = {
      bookedOn: day, valueOn: iVal >= 0 ? parseBankDate(cell(r, iVal), mapping.dateFormat) : null, amountCents: cents, currency: (cell(r, iCcy) || "EUR").toUpperCase().slice(0, 3),
      counterparty: cell(r, iCp).replace(/\s+/g, " "), counterpartyIban: cell(r, iCpIban).replace(/\s/g, "").toUpperCase(), purpose: iPur.map((i) => cell(r, i)).filter(Boolean).join(" ").replace(/\s+/g, " "),
      reference: cell(r, iRef), bankRef: cell(r, iBank), accountIban: cell(r, iAcc).replace(/\s/g, "").toUpperCase(),
    };
    out.lines.push(line);
  });
  const total = out.lines.length + bad;
  if (!out.lines.length) throw new UserError(bad ? `Не удалось разобрать ни одной строки. ${problems.join("; ")}. Проверьте колонки и формат даты в мастере.` : "В файле нет операций, подходящих под выбранное сопоставление.", 422);
  if (bad > 0 && bad / total > 0.2) throw new UserError(`Не удалось разобрать ${bad} из ${total} строк (${problems.join("; ")}). Похоже, колонки выбраны неверно: поправьте сопоставление.`, 422);
  if (bad > 0) out.warnings.push(`Пропущено строк, которые не удалось разобрать: ${bad} (${problems.join("; ")}).`);
  if (out.lines.length > MAX_LINES) throw new UserError(`В выписке больше ${MAX_LINES.toLocaleString("ru-RU")} операций. Скачайте её по частям (по месяцам).`, 422);
  const days = out.lines.map((l) => l.bookedOn).sort();
  out.periodFrom = days[0]; out.periodTo = days[days.length - 1];
  const accs = [...new Set(out.lines.map((l) => l.accountIban).filter(Boolean))];
  out.accountIban = accs[0] ?? "";
  if (accs.length > 1) out.warnings.push(`В файле несколько счетов клиента (${accs.slice(0, 3).join(", ")}): проверьте, что выписка относится к одному счёту.`);
  const ccys = [...new Set(out.lines.map((l) => l.currency))];
  out.currency = ccys.length === 1 ? ccys[0] : "EUR";
  if (ccys.some((c) => c !== "EUR")) out.warnings.push(`Есть операции не в евро (${ccys.filter((c) => c !== "EUR").join(", ")}): они загружены, но не сопоставляются автоматически.`);
  void profileName;
  return out;
}
