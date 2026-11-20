/**
 * /inbox при `ui.owner_v2` (03-spec §10.2 П9): чипы «Новые заявки · Ждут ответа · Все».
 * «Новые заявки» = открытые диалоги людей, которые появились в CRM за период «Сегодня» (месяц по сегодня): ТЕ ЖЕ люди, что считает `crmLeads`
 * (`lib/numbers`, число «Заявки»): человек считается по самой ранней из дат — контакт или его первая сделка.
 */
import { sql, type SQL } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import { crmLeads, resolveRange, type CrmLeads } from "../numbers";
import { newPeopleIdsSql } from "../numbers/leads";
import { ymd } from "../time";

export const INBOX_VIEWS_V2 = [
  { key: "new", label: "Новые заявки" },
  { key: "unread", label: "Ждут ответа" },
  { key: "all", label: "Все" },
] as const;
export type InboxViewV2 = (typeof INBOX_VIEWS_V2)[number]["key"];
export const isViewV2 = (v: string | undefined): v is InboxViewV2 => INBOX_VIEWS_V2.some((x) => x.key === v);

/** The SAME period as «Новые заявки» on «Сегодня» (month by today): the number of the chip = the number on the main screen. */
export const NEW_LEADS_PRESET = "mtd" as const;
export const newLeadsRange = (now = new Date()) => resolveRange(NEW_LEADS_PRESET, ymd(now), "today");

/** SQL: «новый человек» периода: ТОТ ЖЕ запрос, что считает `crmLeads` (одна функция в `lib/numbers/leads`). */
export const newPeopleIds = (biz: Business[], range: ReturnType<typeof newLeadsRange>): SQL => newPeopleIdsSql(biz, range);

export type InboxChipCounts = { new: number; unread: number; all: number; leads: CrmLeads };

/** Числа на чипах. «Новые» берётся из `crmLeads` (одно число с «Сегодня»), остальные — открытые диалоги. */
export async function inboxChipCounts(biz: Business[], now = new Date()): Promise<InboxChipCounts> {
  const range = newLeadsRange(now);
  const cv = schema.conversations;
  const [leads, rows] = await Promise.all([
    crmLeads({ biz, unassigned: false }, range),
    db().execute(sql`select count(*) filter (where status <> 'closed')::int as open, count(*) filter (where status <> 'closed' and sla_due_at is not null)::int as waiting
      from ${cv} where business in ${biz}`) as unknown as Promise<{ open: number; waiting: number }[]>,
  ]);
  return { new: leads.value ?? 0, unread: rows[0]?.waiting ?? 0, all: rows[0]?.open ?? 0, leads };
}
