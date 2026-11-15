import { eq, inArray, or } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business, Contact } from "../db/schema";
import { parseCsv, toCsv } from "../csv";
import { foldTerm } from "./search";
import { normalizePhone, phoneProblem } from "./service";
import { UserError } from "./errors";
import { withTx, SYSTEM } from "../mutate";
import { grantConsent, revokeAllMarketing } from "../consent/service";
import { MARKETING_PURPOSE } from "../consent/purposes";

export const MAX_IMPORT_ROWS = 2000;

type Field = "name" | "firstName" | "lastName" | "phone" | "email" | "instagram" | "language" | "tags" | "address" | "note" | "consent" | "unsubscribed" | "source";

/** Header names (any of RU / LV / EN, folded: no diacritics, lower case) that map to a contact field. */
const SYNONYMS: Record<Field, string[]> = {
  name: ["имя", "фио", "имя и фамилия", "клиент", "контакт", "name", "full name", "fullname", "client", "customer", "vards", "vards uzvards", "klients", "vards, uzvards"],
  firstName: ["first name", "firstname", "имя клиента"],
  lastName: ["фамилия", "last name", "lastname", "surname", "uzvards"],
  phone: ["телефон", "тел", "мобильный", "номер", "phone", "tel", "mobile", "phone number", "talrunis", "talrunis (mob)", "mob"],
  email: ["почта", "email", "e-mail", "mail", "эл почта", "электронная почта", "e-pasts", "epasts"],
  instagram: ["instagram", "инстаграм", "insta", "ig"],
  language: ["язык", "language", "lang", "valoda"],
  tags: ["теги", "метки", "tags", "birkas"],
  address: ["адрес", "address", "adrese"],
  note: ["заметка", "комментарий", "примечание", "note", "notes", "comment", "piezimes", "piezīmes"],
  consent: ["согласие", "согласие на рассылку", "consent", "marketing consent", "piekrisana", "marketing"],
  unsubscribed: ["отписан", "отписался", "отписка", "стоп", "unsubscribed", "unsubscribe", "opt out", "optout", "stop", "atteicies", "atteicies no razotajiem"],
  source: ["источник", "source", "avots"],
};
const KNOWN_FIELDS = Object.keys(SYNONYMS) as Field[];

/** Which CSV column feeds which field (first match wins; «Имя» + «Фамилия» are joined). */
export function mapHeaders(headers: string[]): Partial<Record<Field, number>> {
  const out: Partial<Record<Field, number>> = {};
  const folded = headers.map((h) => foldTerm(h).replace(/[_\s]+/g, " ").trim());
  const take = (f: Field, exact = true) => {
    const i = folded.findIndex((h, idx) => !Object.values(out).includes(idx) && (exact ? SYNONYMS[f].some((s) => foldTerm(s).trim() === h) : false));
    if (i >= 0) out[f] = i;
  };
  for (const f of ["lastName", "firstName", "name", "phone", "email", "instagram", "language", "tags", "address", "note", "consent", "unsubscribed", "source"] as Field[]) take(f);
  // «Имя» + «Фамилия» both present: the first column is the first name.
  if (out.lastName !== undefined && out.name !== undefined && out.firstName === undefined) { out.firstName = out.name; delete out.name; }
  return out;
}

const TRUE_WORDS = new Set(["да", "yes", "y", "true", "1", "ja", "jā", "ok", "+", "согласен", "согласна", "agree"]);
export const isYes = (v: string) => TRUE_WORDS.has(foldTerm(v).trim());

const LANG: Record<string, "lv" | "ru" | "en"> = { lv: "lv", latviesu: "lv", latvian: "lv", латышский: "lv", ru: "ru", русский: "ru", russian: "ru", krievu: "ru", en: "en", english: "en", английский: "en", anglu: "en" };
const SOURCE: Record<string, Contact["source"]> = {
  instagram: "instagram", инстаграм: "instagram", whatsapp: "whatsapp", ватсап: "whatsapp", telegram: "telegram", телеграм: "telegram",
  email: "email", почта: "email", sms: "sms", phone: "phone", звонок: "phone", telefons: "phone", web: "web", сайт: "web", altegio: "altegio",
};

export type ImportRow = {
  line: number; // 1-based line in the file (header = 1)
  name: string; phone: string | null; email: string | null; igUsername: string | null; language: "lv" | "ru" | "en" | null;
  tags: string[]; address: string | null; note: string; consent: boolean; unsubscribed: boolean; source: Contact["source"];
};
export type RowIssue = { line: number; reason: string; cells: string[] };

export type Analysis = {
  encoding: string; delimiter: string; headers: string[]; mapping: Partial<Record<Field, string>>; total: number;
  rows: ImportRow[]; issues: RowIssue[]; unmapped: string[];
};

/** Parse and validate the file. Nothing is written. */
export function analyzeContactsCsv(bytes: Uint8Array): Analysis {
  const p = parseCsv(bytes);
  if (!p.headers.length || p.rows.length === 0) throw new UserError("В файле нет строк с данными. Первая строка должна быть заголовком (Имя, Телефон, Почта…).", 422);
  if (p.rows.length > MAX_IMPORT_ROWS) throw new UserError(`В файле ${p.rows.length} строк, за один раз можно загрузить не больше ${MAX_IMPORT_ROWS}. Разделите файл на части.`, 422);
  const map = mapHeaders(p.headers);
  if (map.name === undefined && map.firstName === undefined && map.phone === undefined && map.email === undefined) {
    throw new UserError("Не нашёл колонок «Имя», «Телефон» или «Почта». Проверьте заголовки в первой строке файла.", 422);
  }
  const cell = (r: string[], f: Field) => (map[f] === undefined ? "" : (r[map[f]!] ?? "").trim());
  const rows: ImportRow[] = [], issues: RowIssue[] = [];
  p.rows.forEach((r, i) => {
    const line = i + 2;
    const name = [cell(r, "firstName"), cell(r, "lastName")].filter(Boolean).join(" ") || cell(r, "name");
    const phoneRaw = cell(r, "phone"), emailRaw = cell(r, "email").toLowerCase();
    if (!name && !phoneRaw && !emailRaw) { issues.push({ line, reason: "Пустая строка: нет имени, телефона и почты", cells: r }); return; }
    const pp = phoneProblem(phoneRaw);
    if (pp) { issues.push({ line, reason: pp, cells: r }); return; }
    if (emailRaw && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(emailRaw)) { issues.push({ line, reason: `Неверная почта «${emailRaw}»`, cells: r }); return; }
    if (name.length > 120) { issues.push({ line, reason: "Имя длиннее 120 символов", cells: r }); return; }
    const lang = LANG[foldTerm(cell(r, "language"))] ?? null;
    rows.push({
      line, name: name || normalizePhone(phoneRaw) || emailRaw, phone: normalizePhone(phoneRaw), email: emailRaw || null,
      igUsername: cell(r, "instagram").replace(/^@/, "") || null, language: lang,
      tags: cell(r, "tags").split(/[,;|]/).map((t) => t.trim()).filter(Boolean).slice(0, 20),
      address: cell(r, "address") || null, note: cell(r, "note").slice(0, 4000), consent: isYes(cell(r, "consent")), unsubscribed: isYes(cell(r, "unsubscribed")),
      source: SOURCE[foldTerm(cell(r, "source"))] ?? null,
    });
  });
  const mapping = Object.fromEntries(KNOWN_FIELDS.filter((f) => map[f] !== undefined).map((f) => [f, p.headers[map[f]!]])) as Analysis["mapping"];
  const used = new Set(Object.values(map));
  return { encoding: p.encoding, delimiter: p.delimiter === "\t" ? "табуляция" : p.delimiter, headers: p.headers, mapping, total: p.rows.length, rows, issues, unmapped: p.headers.filter((_, i) => !used.has(i)) };
}

export type ImportOptions = { business: Business; importConsent: boolean; tag?: string; now?: Date };
export type ImportReport = { created: number; updated: number; skipped: number; errors: RowIssue[]; skippedRows: RowIssue[]; errorsCsv: string | null; tag: string };

const monthTag = (d: Date) => `import-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;

/**
 * Create or update contacts. Existing contacts are found by phone or email and only get what they lack (name, email, phone,
 * address, tags, business); nothing is overwritten. Marketing consent is NOT imported unless `importConsent` is on AND the row
 * has a truthy consent cell; it is written to the consent journal (`grantConsent`, source «import»), its date is the import date.
 * A row marked «отписан / unsubscribed» withdraws every marketing consent of an existing contact (`revokeAllMarketing`).
 * Every imported/updated contact gets the tag `import-YYYY-MM`.
 */
export async function importContacts(a: Analysis, o: ImportOptions, dryRun = false): Promise<ImportReport> {
  const now = o.now ?? new Date();
  const tag = o.tag ?? monthTag(now);
  const c = schema.contacts;
  const phones = [...new Set(a.rows.map((r) => r.phone).filter((x): x is string => !!x))];
  const emails = [...new Set(a.rows.map((r) => r.email).filter((x): x is string => !!x))];
  const existing: Contact[] = [];
  for (let i = 0; i < Math.max(phones.length, emails.length, 1); i += 500) {
    const ph = phones.slice(i, i + 500), em = emails.slice(i, i + 500);
    if (!ph.length && !em.length) break;
    existing.push(...await db().select().from(c).where(or(ph.length ? inArray(c.phone, ph) : undefined, em.length ? inArray(c.email, em) : undefined)));
  }
  const byPhone = new Map(existing.filter((x) => x.phone).map((x) => [x.phone!, x]));
  const byEmail = new Map(existing.filter((x) => x.email).map((x) => [x.email!, x]));
  const seen = new Set<string>();
  const skippedRows: RowIssue[] = [];
  const toCreate: (typeof c.$inferInsert)[] = [];
  let updated = 0;
  /** Channels a row consents to (never for an unsubscribed row). */
  const consentFor = (r: ImportRow): ("whatsapp" | "email")[] => {
    if (!o.importConsent || !r.consent || r.unsubscribed) return [];
    return [...(r.phone ? ["whatsapp" as const] : []), ...(r.email ? ["email" as const] : [])];
  };
  const toGrant: { id: string; channels: ("whatsapp" | "email")[] }[] = [];
  const toRevoke: string[] = [];
  const pendingNew: ("whatsapp" | "email")[][] = [];
  const rawCells = (r: ImportRow) => [r.name, r.phone ?? "", r.email ?? ""];
  for (const r of a.rows) {
    const key = r.phone ?? r.email ?? `${r.name}#${r.line}`;
    if (seen.has(key) || (r.email && seen.has(r.email))) { skippedRows.push({ line: r.line, reason: "Дубль внутри файла: этот телефон или почта уже были выше", cells: rawCells(r) }); continue; }
    seen.add(key); if (r.email) seen.add(r.email);
    const found = (r.phone && byPhone.get(r.phone)) || (r.email && byEmail.get(r.email)) || null;
    if (found) {
      const patch: Partial<typeof c.$inferInsert> = {};
      if (!found.name && r.name) patch.name = r.name;
      if (!found.phone && r.phone) patch.phone = r.phone;
      if (!found.email && r.email) patch.email = r.email;
      if (!found.igUsername && r.igUsername) patch.igUsername = r.igUsername;
      if (!found.address && r.address) patch.address = r.address;
      if (!found.note && r.note) patch.note = r.note;
      if (!found.businesses.includes(o.business)) patch.businesses = [...found.businesses, o.business];
      const tags = [...new Set([...found.tags, ...r.tags, tag])];
      if (tags.length !== found.tags.length) patch.tags = tags;
      const channels = consentFor(r).filter((ch) => !found.consent[ch]);
      const revoke = r.unsubscribed && Object.keys(found.consent).length > 0;
      if (channels.length) toGrant.push({ id: found.id, channels });
      if (revoke) toRevoke.push(found.id);
      if (channels.length || revoke) patch.tags ??= found.tags;
      if (Object.keys(patch).length) { updated++; if (!dryRun) await db().update(c).set(patch).where(eq(c.id, found.id)); }
      else skippedRows.push({ line: r.line, reason: "Уже есть в базе, новых данных нет", cells: rawCells(r) });
      continue;
    }
    toCreate.push({
      name: r.name, phone: r.phone, email: r.email, igUsername: r.igUsername, language: r.language ?? "lv", businesses: [o.business],
      tags: [...new Set([...r.tags, tag])], source: r.source, address: r.address, note: r.note,
    });
    pendingNew.push(consentFor(r));
  }
  if (!dryRun) {
    for (let i = 0; i < toCreate.length; i += 200) {
      const made = await db().insert(c).values(toCreate.slice(i, i + 200)).returning({ id: c.id });
      made.forEach((m, k) => { if (pendingNew[i + k].length) toGrant.push({ id: m.id, channels: pendingNew[i + k] }); });
    }
    // Consents and withdrawals go through the journal, never straight into the contacts cache.
    for (const g of toGrant) {
      await withTx(async (tx) => { for (const ch of g.channels) await grantConsent(tx, g.id, { purpose: MARKETING_PURPOSE[ch], channel: ch, source: "import", evidence: { tag, at: now.toISOString() }, actor: SYSTEM }); });
    }
    for (const id of toRevoke) await withTx((tx) => revokeAllMarketing(tx, id, { source: "import", evidence: { tag }, actor: SYSTEM }));
  }
  const errorsCsv = a.issues.length ? toCsv(a.issues.map((e) => [e.line, e.reason, ...e.cells]), { headers: ["Строка", "Причина", ...a.headers] }) : null;
  return { created: toCreate.length, updated, skipped: skippedRows.length, errors: a.issues, skippedRows, errorsCsv, tag };
}
