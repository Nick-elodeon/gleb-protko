/**
 * /inbox (Main.dc.html, 16.12): чипы «Новые · Мои · Ждут ответа · Все». Число на чипе = строкам списка под ним.
 *  - «Новые» — открытые диалоги, чья заявка ждёт «Принять» (`inbox_leads.status = pending`);
 *  - «Мои» — открытые диалоги, где ответственный — я;
 *  - «Ждут ответа» — клиент написал, никто не ответил (идёт таймер первого ответа);
 *  - «Все» — все диалоги бизнеса, и закрытые.
 */
import { and, eq, inArray, isNotNull, ne, sql, type SQL } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import { t } from "@/i18n";

export const INBOX_VIEWS = [
  { key: "new", get label() { return t("inbox.view.new"); } },
  { key: "mine", get label() { return t("inbox.view.mine"); } },
  { key: "unread", get label() { return t("inbox.view.waiting"); } },
  { key: "all", get label() { return t("inbox.view.all"); } },
] as const;
export type InboxView = (typeof INBOX_VIEWS)[number]["key"];
export const isInboxView = (v: string | undefined): v is InboxView => INBOX_VIEWS.some((x) => x.key === v);

const cv = schema.conversations;
/** Диалоги с заявкой, которая ждёт «Принять». */
export const pendingLeadConvs = (biz: Business[]): SQL =>
  sql`${cv.id} in (select ${schema.inboxLeads.conversationId} from ${schema.inboxLeads} where ${schema.inboxLeads.status} = 'pending' and ${schema.inboxLeads.business} in ${biz} and ${schema.inboxLeads.conversationId} is not null)`;

/** Условия списка для чипа (без фильтра канала). */
export function viewConds(view: InboxView, biz: Business[], userId: string | null): SQL[] {
  const c: SQL[] = [inArray(cv.business, biz)];
  if (view !== "all") c.push(ne(cv.status, "closed"));
  if (view === "new") c.push(pendingLeadConvs(biz));
  if (view === "mine") c.push(userId ? eq(cv.assigneeId, userId) : sql`false`);
  if (view === "unread") c.push(isNotNull(cv.slaDueAt));
  return c;
}

export type InboxChipCounts = Record<InboxView, number>;

export async function inboxChipCounts(biz: Business[], userId: string | null): Promise<InboxChipCounts> {
  if (!biz.length) return { new: 0, mine: 0, unread: 0, all: 0 };
  const out = {} as InboxChipCounts;
  for (const v of INBOX_VIEWS) {
    const [r] = await db().select({ n: sql<number>`count(*)::int` }).from(cv).where(and(...viewConds(v.key, biz, userId)));
    out[v.key] = r?.n ?? 0;
  }
  return out;
}

/** Открытый вид по умолчанию: есть новые — «Новые», иначе ждут ответа — «Ждут ответа», иначе «Все». */
export const defaultView = (c: InboxChipCounts): InboxView => (c.new > 0 ? "new" : c.unread > 0 ? "unread" : "all");
