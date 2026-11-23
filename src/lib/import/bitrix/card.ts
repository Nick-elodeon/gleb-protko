/**
 * Что показать в карточке перенесённой сделки: свои поля с понятными подписями (пустые скрыты, служебные — в свёрнутом
 * «Все поля из Bitrix»), чувствительные — только подпись (значение открывает владелец), компания, товарные строки, история.
 */
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { CustomValue, CustomValues, Deal } from "@/lib/db/schema";
import { fmtMoney } from "@/lib/money";
import { dm } from "@/lib/time";
import { t } from "@/i18n";
import { BITRIX_ORIGIN, BITRIX_SYSTEM as SYS } from "./protocol";
import { str } from "./normalize";

export type FieldLine = { code: string; label: string; text: string; links?: { name: string; href: string }[] };

const ISO_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?([+-]\d{2}:?\d{2}|Z)?)?$/;

/** Значение для глаз: даты, деньги, «Да», файлы ссылками на Bitrix. */
export function fieldText(v: CustomValue["value"]): Pick<FieldLine, "text" | "links"> {
  if (v === null || v === undefined) return { text: "" };
  if (typeof v === "boolean") return { text: v ? t("orders.bitrix.yes") : "" };
  if (typeof v === "number") return { text: String(v).replace(".", ",") };
  if (typeof v === "string") return { text: ISO_RE.test(v) ? dm(v, /T\d{2}:\d{2}/.test(v) && !/T00:00(:00)?/.test(v)) : v };
  if (Array.isArray(v)) return { text: v.map((x) => (ISO_RE.test(x) ? dm(x) : x)).join(", ") };
  if ("cents" in v) return { text: fmtMoney(v.cents) };
  if ("files" in v) {
    const links = v.files.map((f, i) => ({ name: f.name || t("orders.bitrix.fileN", { n: i + 1 }), href: f.url ? (f.url.startsWith("http") ? f.url : `${BITRIX_ORIGIN}${f.url}`) : "" })).filter((l) => l.href);
    return { text: t("orders.bitrix.files", { n: v.files.length }), links };
  }
  return { text: "" };
}

export function splitCustom(custom: CustomValues): { main: FieldLine[]; service: FieldLine[]; sensitive: { code: string; label: string }[] } {
  const main: FieldLine[] = [], service: FieldLine[] = [], sensitive: { code: string; label: string }[] = [];
  for (const [code, v] of Object.entries(custom ?? {})) {
    if (v.sensitive) { sensitive.push({ code, label: v.label }); continue; }
    const { text, links } = fieldText(v.value);
    if (!text) continue;
    (v.service ? service : main).push({ code, label: v.label || code, text, ...(links?.length ? { links } : {}) });
  }
  return { main, service, sensitive };
}

/** Стандартные поля, уже разложенные по карточке: в «Все поля» не повторяются. */
const MAPPED = new Set(["ID", "TITLE", "STAGE_ID", "CATEGORY_ID", "OPPORTUNITY", "CURRENCY_ID", "CONTACT_ID", "CONTACT_IDS", "COMPANY_ID", "ASSIGNED_BY_ID",
  "DATE_CREATE", "DATE_MODIFY", "MOVED_TIME", "CLOSEDATE", "SOURCE_ID", "UTM_CAMPAIGN", "COMMENTS", "STAGE_SEMANTIC_ID", "LEAD_ID", "STATUS_ID", "STATUS_SEMANTIC_ID",
  "NAME", "LAST_NAME", "SECOND_NAME", "PHONE", "EMAIL", "IM", "WEB", "DATE_CLOSED"]);

export type DealExtras = {
  number: string | null;
  main: FieldLine[]; service: FieldLine[]; sensitive: { code: string; label: string }[];
  company: (Pick<typeof schema.companies.$inferSelect, "id" | "name" | "regNo" | "legalAddress" | "bank" | "phone" | "email"> & { hasAccount: boolean }) | null;
  rows: (typeof schema.dealProductRows.$inferSelect)[]; rowsTotalCents: number;
  history: { id: string; kind: string; text: string; at: Date }[];
  smart: { id: string; type: string | null; title: string; stage: string; amountCents: number; fields: { label: string; text: string }[] }[];
};

export async function dealExtras(deal: Deal): Promise<DealExtras> {
  const ext = deal.externalId ?? "";
  const [kind, num] = ext.includes(":") ? ext.split(":") : [null, null];
  const [company, rows, history, secrets, arch, defs, smart, users, statuses] = await Promise.all([
    deal.companyId ? db().select().from(schema.companies).where(eq(schema.companies.id, deal.companyId)) : Promise.resolve([]),
    db().select().from(schema.dealProductRows).where(eq(schema.dealProductRows.dealId, deal.id)).orderBy(asc(schema.dealProductRows.sort)),
    db().select({ id: schema.activities.id, kind: schema.activities.kind, text: schema.activities.text, at: schema.activities.createdAt }).from(schema.activities)
      .where(and(eq(schema.activities.ref, `deal:${deal.id}`), eq(schema.activities.actor, SYS))).orderBy(desc(schema.activities.createdAt)).limit(200),
    db().select({ field: schema.sensitiveValues.field, label: schema.sensitiveValues.label }).from(schema.sensitiveValues)
      .where(and(eq(schema.sensitiveValues.entityType, "deal"), eq(schema.sensitiveValues.entityId, deal.id))),
    kind && num ? db().select({ data: schema.sourceArchive.data }).from(schema.sourceArchive).where(and(eq(schema.sourceArchive.system, SYS), eq(schema.sourceArchive.kind, kind), eq(schema.sourceArchive.externalId, num))) : Promise.resolve([]),
    db().select({ code: schema.customFieldDefs.code, label: schema.customFieldDefs.label, type: schema.customFieldDefs.type }).from(schema.customFieldDefs).where(and(eq(schema.customFieldDefs.system, SYS), eq(schema.customFieldDefs.entity, kind ?? "deal"))),
    db().select({ ext: schema.externalRefs.externalId, data: schema.sourceArchive.data }).from(schema.externalRefs)
      .innerJoin(schema.sourceArchive, and(eq(schema.sourceArchive.system, schema.externalRefs.system), eq(schema.sourceArchive.kind, schema.externalRefs.kind), eq(schema.sourceArchive.externalId, schema.externalRefs.externalId)))
      .where(and(eq(schema.externalRefs.system, SYS), eq(schema.externalRefs.kind, "smartItem"), eq(schema.externalRefs.localId, deal.id))),
    db().select({ ext: schema.externalRefs.externalId, name: schema.users.name }).from(schema.externalRefs).innerJoin(schema.users, eq(schema.users.id, schema.externalRefs.localId))
      .where(and(eq(schema.externalRefs.system, SYS), eq(schema.externalRefs.kind, "user"))),
    db().select({ ext: schema.sourceArchive.externalId, name: sql<string>`${schema.sourceArchive.data}->>'NAME'` }).from(schema.sourceArchive)
      .where(and(eq(schema.sourceArchive.system, SYS), eq(schema.sourceArchive.kind, "status"))),
  ]);
  const { main, service, sensitive } = splitCustom(deal.custom);
  for (const s of secrets) if (!sensitive.some((x) => x.code === s.field)) sensitive.push({ code: s.field, label: s.label });
  const defOf = new Map(defs.map((d) => [d.code, d]));
  const userOf = new Map(users.map((u) => [u.ext, u.name]));
  const statusName = new Map(statuses.map((s) => [s.ext.slice(s.ext.indexOf(":") + 1), s.name]));
  const data = arch[0]?.data ?? {};
  for (const [code, v] of Object.entries(data)) {
    if (code.startsWith("UF_") || MAPPED.has(code) || v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length)) continue;
    if (v && typeof v === "object" && (v as { $sensitive?: boolean }).$sensitive) continue;
    // поле без подписи в описании полей Bitrix — служебное: не показываем код вместо названия
    const def = defOf.get(code);
    if (!def || !def.label || def.label === code) continue;
    const raw = str(v);
    if (raw === "N") continue;
    const text = /_BY_ID$/.test(code) || def.type === "user" ? userOf.get(raw) ?? raw : def.type === "crm_status" ? statusName.get(raw) ?? raw : raw === "Y" ? t("orders.bitrix.yes") : typeof v === "object" ? JSON.stringify(v)
      : ISO_RE.test(raw) ? dm(raw, def.type === "datetime") : raw;
    if (text) service.push({ code, label: def.label, text });
  }
  const co = company[0];
  return {
    number: num, main, service, sensitive,
    company: co ? { id: co.id, name: co.name, regNo: co.regNo, legalAddress: co.legalAddress, bank: co.bank, phone: co.phone, email: co.email, hasAccount: !!co.accountEnc } : null,
    rows, rowsTotalCents: rows.reduce((s, r) => s + Math.round(r.priceCents * Number(r.quantity)), 0),
    history,
    smart: smart.map((s) => smartLine(s.ext, s.data, statusName)),
  };
}

/** Смарт-процесс Bitrix у сделки («Оплата по сделке», «Комната», «Химчистка»): название процесса, этап словами, сумма и свои поля с подписями.
 *  Подписи полей и название процесса сборщик кладёт рядом с записью (_typeTitle, _labels); без них — только то, что есть. */
function smartLine(ext: string, data: Record<string, unknown>, statusName: Map<string, string>): DealExtras["smart"][number] {
  const item = (data.item ?? {}) as Record<string, unknown>;
  const st = str(item.stageId ?? item.STAGE_ID);
  const labels = (data._labels && typeof data._labels === "object" ? data._labels : {}) as Record<string, string>;
  const fields: { label: string; text: string }[] = [];
  for (const [code, v] of Object.entries(item)) {
    if (!/^ufCrm/i.test(code) || v === null || v === undefined || v === "" || v === "N" || (Array.isArray(v) && !v.length)) continue;
    const label = labels[code];
    if (!label) continue;
    const raw = str(v);
    const money = /^(-?\d+(?:\.\d+)?)\|([A-Z]{3})$/.exec(raw);
    const text = money ? fmtMoney(Math.round(Number(money[1]) * 100)) : raw === "Y" ? t("orders.bitrix.yes") : ISO_RE.test(raw) ? dm(raw, false) : typeof v === "object" ? JSON.stringify(v) : raw;
    fields.push({ label, text });
  }
  const amount = Number(str(item.opportunity ?? item.OPPORTUNITY)) || 0;
  return { id: ext, type: str(data._typeTitle) || null, title: str(item.title ?? item.TITLE) || ext, stage: statusName.get(st) ?? st, amountCents: Math.round(amount * 100), fields };
}

/** Есть ли у сделки что-то из Bitrix (для бейджа и разделов). */
export const isBitrixDeal = (d: Pick<Deal, "externalSystem">) => d.externalSystem === SYS;
