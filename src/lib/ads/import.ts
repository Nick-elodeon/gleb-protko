/**
 * Ввод рекламных отчётов без токена: CSV из Meta Ads Manager (экспорт «по дням, по объявлениям») и ручная строка.
 * Чистый разбор (`parseAdsCsv`) + запись (`importAdRows`). Идемпотентно: ключ (id объявления, день); повторная загрузка
 * того же файла ничего не удваивает. Строки без id получают стабильный id от имён кампании/группы/объявления.
 */
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import { parseCsv } from "../csv";
import { UserError } from "../crm/errors";

export const MAX_CSV_BYTES = 5 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 20_000;
export const MANUAL_ACCOUNT = "manual";

export type ImportRow = {
  date: string; campaignId: string; campaignName: string; adsetId: string | null; adId: string; adName: string; creativeName: string | null;
  spendCents: number; impressions: number; reach: number | null; clicks: number; purchases: number; purchaseValueCents: number; leads: number; frequency: number | null; currency: string;
};
export type RowIssue = { line: number; problem: string };
export type ParsedAds = { rows: ImportRow[]; issues: RowIssue[]; skipped: number; currency: string; headers: { found: string[]; missingRequired: string[] } };

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** Синонимы столбцов: Meta (EN/RU/LV) и наши. Первое совпавшее выигрывает. */
const ALIASES: Record<string, string[]> = {
  date: ["day", "date", "reporting starts", "день", "дата", "начало отчётности", "начало отчетности", "diena", "datums"],
  campaignId: ["campaign id", "id кампании", "kampaņas id"],
  campaignName: ["campaign name", "campaign", "название кампании", "кампания", "kampaņas nosaukums", "kampaņa"],
  adsetId: ["ad set id", "adset id", "id группы объявлений"],
  adsetName: ["ad set name", "adset name", "название группы объявлений", "группа объявлений", "reklāmu kopas nosaukums"],
  adId: ["ad id", "id объявления", "reklāmas id"],
  adName: ["ad name", "название объявления", "объявление", "reklāmas nosaukums", "reklāma", "creative", "креатив"],
  spend: ["amount spent", "spend", "cost", "потрачено", "расход", "затраты", "iztērētā summa", "izdevumi"],
  impressions: ["impressions", "показы", "izrādīšanas reizes", "parādījumi"],
  reach: ["reach", "охват", "sasniegtie cilvēki", "sasniegums"],
  frequency: ["frequency", "частота", "biežums"],
  clicks: ["link clicks", "clicks all", "clicks", "клики по ссылке", "клики", "клики все", "klikšķi uz saites", "klikšķi"],
  purchases: ["purchases", "website purchases", "покупки", "pirkumi"],
  purchaseValue: ["purchases conversion value", "purchase conversion value", "website purchases conversion value", "purchase value", "ценность конверсии покупок", "стоимость покупок", "pirkumu vērtība"],
  leads: ["leads", "results", "лиды", "заявки", "результаты", "potenciālie klienti", "rezultāti", "messaging conversations started", "начатые переписки"],
};
const REQUIRED = ["date", "adName", "spend"] as const;

function pick(headers: string[], key: string): number {
  const al = ALIASES[key].map(norm);
  const hs = headers.map(norm);
  for (const a of al) {
    const exact = hs.indexOf(a);
    if (exact >= 0) return exact;
  }
  // «Amount spent (EUR)» и т.п.: заголовок начинается с синонима
  for (const a of al) {
    const i = hs.findIndex((h) => h === a || h.startsWith(`${a} `));
    if (i >= 0) return i;
  }
  return -1;
}

/** «1 234,56» / «1,234.56» / «1234.56» / «€12» → число; пусто и «—» → 0. */
export function parseNumber(raw: string | undefined): number | null {
  if (raw === undefined) return 0;
  let s = raw.replace(/[\s €$]/g, "").replace(/[A-Za-z]{3}$/, "");
  if (s === "" || s === "-" || s === "—") return 0;
  const lastComma = s.lastIndexOf(","), lastDot = s.lastIndexOf(".");
  if (lastComma >= 0 && lastDot >= 0) s = lastComma > lastDot ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  else if (lastComma >= 0) s = /^\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, "") : s.replace(",", ".");
  else if (lastDot >= 0 && /^\d{1,3}(\.\d{3}){2,}$/.test(s)) s = s.replace(/\./g, "");
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function parseDate(raw: string): string | null {
  const s = raw.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  let y: number, mo: number, d: number;
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else if ((m = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(s))) { d = +m[1]; mo = +m[2]; y = +m[3]; }
  else return null;
  const t = Date.UTC(y, mo - 1, d);
  const dt = new Date(t);
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, "0")}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

const hashId = (prefix: string, ...parts: string[]) => `${prefix}:${createHash("sha1").update(parts.map((p) => p.trim().toLowerCase()).join("|")).digest("hex").slice(0, 16)}`;

/** Одна строка (общая для CSV и ручного ввода): проверки и приведение. */
export function normalizeRow(r: Partial<Record<string, string | number | null | undefined>>, now = new Date()): { row: ImportRow } | { problem: string } {
  const text = (v: unknown, max = 200) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
  const date = parseDate(text(r.date, 20));
  if (!date) return { problem: "не понятна дата" };
  const today = new Date(now.getTime() + 36 * 3_600_000).toISOString().slice(0, 10);
  if (date > today) return { problem: "дата в будущем" };
  if (date < new Date(now.getTime() - 800 * 86_400_000).toISOString().slice(0, 10)) return { problem: "дата старше двух лет" };
  const adName = text(r.adName), campaignName = text(r.campaignName), adsetName = text(r.adsetName);
  if (!adName && !text(r.adId)) return { problem: "нет названия объявления" };
  const num = (v: unknown, name: string, int = false) => {
    const n = typeof v === "number" ? v : parseNumber(v === undefined || v === null ? undefined : String(v));
    if (n === null || n < 0 || n > 1e9) throw new Error(`${name}: неверное число`);
    return int ? Math.round(n) : n;
  };
  try {
    const spend = num(r.spend, "расход");
    if (spend > 10_000_000) return { problem: "расход слишком большой" };
    const campaignId = text(r.campaignId) || hashId("m", "c", campaignName || "без кампании");
    const adId = text(r.adId) || hashId("m", "a", campaignName, adsetName, adName);
    const impressions = num(r.impressions, "показы", true), reach = r.reach === undefined || r.reach === "" || r.reach === null ? null : num(r.reach, "охват", true);
    const freqRaw = r.frequency === undefined || r.frequency === "" || r.frequency === null ? null : num(r.frequency, "частота");
    return { row: {
      date, campaignId, campaignName, adsetId: text(r.adsetId) || null, adId, adName: adName || adId, creativeName: adsetName || null,
      spendCents: Math.round(spend * 100), impressions, reach, clicks: num(r.clicks, "клики", true), purchases: num(r.purchases, "покупки", true),
      purchaseValueCents: Math.round(num(r.purchaseValue, "ценность покупок") * 100), leads: num(r.leads, "заявки", true),
      frequency: freqRaw ?? (reach && reach > 0 ? Math.round((impressions / reach) * 100) / 100 : null), currency: text(r.currency, 3).toUpperCase() || "EUR",
    } };
  } catch (e) { return { problem: (e as Error).message }; }
}

/** CSV (байты или текст) → строки и замечания. Ничего в базу не пишет. */
export function parseAdsCsv(input: string | Uint8Array, now = new Date()): ParsedAds {
  const size = typeof input === "string" ? Buffer.byteLength(input) : input.byteLength;
  if (size > MAX_CSV_BYTES) throw new UserError("Файл больше 5 МБ: выгрузите отчёт за более короткий период.", 422);
  const p = parseCsv(input);
  const idx: Record<string, number> = {};
  for (const k of Object.keys(ALIASES)) idx[k] = pick(p.headers, k);
  const missing = REQUIRED.filter((k) => idx[k] < 0);
  const found = Object.keys(idx).filter((k) => idx[k] >= 0);
  const currencyHeader = p.headers[idx.spend] ?? "";
  const cur = /\(([A-Za-z]{3})\)/.exec(currencyHeader)?.[1]?.toUpperCase() ?? "EUR";
  if (missing.length) return { rows: [], issues: [], skipped: 0, currency: cur, headers: { found, missingRequired: missing.map((k) => ({ date: "день", adName: "название объявления", spend: "расход" })[k]) } };
  if (p.rows.length > MAX_IMPORT_ROWS) throw new UserError(`В файле больше ${MAX_IMPORT_ROWS} строк: разбейте отчёт по периодам.`, 422);
  const rows: ImportRow[] = [], issues: RowIssue[] = [];
  let skipped = 0;
  p.rows.forEach((cells, i) => {
    if (cells.every((c) => !c.trim())) return;
    const g = (k: string) => (idx[k] >= 0 ? cells[idx[k]] : undefined);
    // строка «Итого» в конце отчёта Meta не имеет даты
    if (!g("date")?.trim()) { skipped++; return; }
    const res = normalizeRow({
      date: g("date"), campaignId: g("campaignId"), campaignName: g("campaignName"), adsetId: g("adsetId"), adsetName: g("adsetName"), adId: g("adId"), adName: g("adName"),
      spend: g("spend"), impressions: g("impressions"), reach: g("reach"), frequency: g("frequency"), clicks: g("clicks"), purchases: g("purchases"),
      purchaseValue: g("purchaseValue"), leads: g("leads"), currency: cur,
    }, now);
    if ("problem" in res) { if (issues.length < 50) issues.push({ line: i + 2, problem: res.problem }); skipped++; } else rows.push(res.row);
  });
  return { rows, issues, skipped, currency: cur, headers: { found, missingRequired: [] } };
}

export type ImportResult = { inserted: number; updated: number; total: number; conflicts?: number };

/** Запись партиями; одна строка на (объявление, день). Бренд — выбор человека (null: «нераспределённые»). */
export async function importAdRows(rows: ImportRow[], opts: { business: Business | null }): Promise<ImportResult> {
  // внутри файла последняя строка на ключ выигрывает
  const byKey = new Map<string, ImportRow>();
  for (const r of rows) byKey.set(`${r.adId}|${r.date}`, r);
  const list = [...byKey.values()];
  if (!list.length) return { inserted: 0, updated: 0, total: 0 };
  const T = schema.adsAdDaily;
  let inserted = 0, updated = 0, conflicts = 0;
  for (let i = 0; i < list.length; i += 500) {
    const chunk = list.slice(i, i + 500);
    const res = (await db().insert(T).values(chunk.map((r) => ({
      business: opts.business, date: r.date, accountId: MANUAL_ACCOUNT, campaignId: r.campaignId, campaignName: r.campaignName || null, adsetId: r.adsetId, adId: r.adId,
      adName: r.adName, creativeName: r.creativeName, spendCents: r.spendCents, currency: r.currency, impressions: r.impressions, reach: r.reach, clicks: r.clicks,
      purchases: r.purchases, purchaseValueCents: r.purchaseValueCents, leads: r.leads, frequency: r.frequency, syncedAt: new Date(),
    }))).onConflictDoUpdate({
      target: [T.adId, T.date],
      set: {
        // бренд, уже назначенный человеком, не затирается пустым значением новой загрузки
        business: sql`coalesce(excluded.business, ${T.business})`, campaignName: sql`excluded.campaign_name`, adName: sql`excluded.ad_name`, creativeName: sql`excluded.creative_name`,
        spendCents: sql`excluded.spend_cents`, impressions: sql`excluded.impressions`, reach: sql`excluded.reach`, clicks: sql`excluded.clicks`, purchases: sql`excluded.purchases`,
        purchaseValueCents: sql`excluded.purchase_value_cents`, leads: sql`excluded.leads`, frequency: sql`excluded.frequency`, syncedAt: sql`now()`,
      },
      // review-5b: a row of ANOTHER brand (same Meta ad id, or the same names of a manual row) is never overwritten or moved:
      // only rows without a brand, rows of the same brand, or an upload «без бренда» (owner of both brands) update it.
      setWhere: sql`${T.business} is null or excluded.business is null or ${T.business} = excluded.business`,
    }).returning({ inserted: sql<boolean>`(xmax = 0)` }));
    for (const r of res) r.inserted ? inserted++ : updated++;
    conflicts += chunk.length - res.length;
  }
  return { inserted, updated, total: list.length, ...(conflicts ? { conflicts } : {}) };
}
