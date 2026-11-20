/**
 * «Мои заявки сегодня» (03-spec §3.2, менеджер HomeStory): люди, которые появились сегодня (то же определение «нового», что на «Сегодня»
 * и в /inbox: `firstSeenSql` из lib/numbers/leads), и диалоги, где клиент ждёт именно моего ответа. Без денег: только кто, откуда и что ждёт.
 * Берём диалоги, назначенные мне или никому: чужие заявки коллег и уже закрытые диалоги в мой список не попадают.
 */
import { sql } from "drizzle-orm";
import { db } from "../db";
import type { Business } from "../db/schema";
import { firstSeenSql } from "../numbers/leads";
import { resolveRange } from "../numbers";
import { rangeBounds } from "../numbers/period";
import { ymd } from "../time";

export type MyLead = {
  contactId: string; name: string; since: Date; channel: string | null; conversationId: string | null;
  /** клиент написал, и никто не ответил */ waiting: boolean; /** назначена мне (иначе никому) */ mine: boolean; preview: string; isNew: boolean;
};
export type MyLeadsToday = { items: MyLead[]; newToday: number; waiting: number };

export async function myLeadsToday(userId: string, biz: Business[], now = new Date(), limit = 12): Promise<MyLeadsToday> {
  if (!biz.length) return { items: [], newToday: 0, waiting: 0 };
  const day = ymd(now);
  const { from, to } = rangeBounds({ ...resolveRange("7d", day, "today"), from: day, to: day });
  const rows = (await db().execute(sql`
    with fresh as (
      select f.id, f.name, f.at from (${firstSeenSql(biz)}) f
      where f.at >= ${from.toISOString()}::timestamptz and f.at < ${to.toISOString()}::timestamptz
    ), conv as (
      select distinct on (v.contact_id) v.contact_id, v.id, v.channel, v.assignee_id, v.sla_due_at, v.unread, v.last_preview, v.last_message_at
      from conversations v where v.business in ${biz} and v.status <> 'closed'
      order by v.contact_id, v.last_message_at desc
    )
    select c.id as contact_id, c.name, coalesce(fresh.at, conv.last_message_at) as since, conv.channel::text as channel, conv.id as conversation_id,
      (conv.sla_due_at is not null) as waiting, coalesce(conv.assignee_id = ${userId}::uuid, false) as mine, coalesce(conv.last_preview, '') as preview, (fresh.id is not null) as is_new
    from contacts c
    left join fresh on fresh.id = c.id
    left join conv on conv.contact_id = c.id
    where (fresh.id is not null and (
        (conv.id is null and not exists (select 1 from conversations z where z.contact_id = c.id and z.business in ${biz}))  -- форма сайта: диалога ещё нет
        or (conv.id is not null and (conv.assignee_id is null or conv.assignee_id = ${userId}::uuid))))
       or (conv.assignee_id = ${userId}::uuid and conv.sla_due_at is not null)
    order by (conv.sla_due_at is not null) desc, coalesce(fresh.at, conv.last_message_at) desc
    limit ${limit}`)) as unknown as { contact_id: string; name: string; since: Date | string; channel: string | null; conversation_id: string | null; waiting: boolean; mine: boolean; preview: string; is_new: boolean }[];
  const items = rows.map((r) => ({
    contactId: r.contact_id, name: r.name, since: new Date(r.since), channel: r.channel, conversationId: r.conversation_id,
    waiting: r.waiting, mine: r.mine, preview: r.preview, isNew: r.is_new,
  }));
  return { items, newToday: items.filter((i) => i.isNew).length, waiting: items.filter((i) => i.waiting).length };
}
