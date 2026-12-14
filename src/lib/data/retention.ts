/**
 * Retention (GDPR Art. 5(1)(e)): the daily worker only REPORTS. It finds what is older than the rules in `settings.data.retention`
 * (a dry run), stores a report (ids and counts, no personal data) and asks the owner for `data.retention` in «Решения».
 * Nothing is deleted before the owner approves; after the approval only what is in the report AND still qualifies is removed.
 *
 * Rules (defaults are proposals, the owner changes them):
 *  - conversations: a client with no orders, payments, passes or recent visits, last message older than N months (36) → messages
 *    and dialogs go, the client card stays;
 *  - leads: a client with no orders, payments, bookings or passes, last activity older than N months (24) → full erasure
 *    (`executeErasure`, the card is deleted);
 *  - waivers: health questionnaire details N months (12) after the last visit → the same wipe as `purgeDueWaivers`.
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { db, schema } from "../db";
import type { RetentionItem, RetentionReport } from "../db/schema/data";
import { requestApproval } from "../approvals/service";
import type { ApprovalResult } from "../approvals/types";
import { deliverMany } from "../notify";
import { emit, mutate, withTx, type Actor } from "../mutate";
import { getSetting } from "../settings";
import { normalizeRetention } from "./retention-config";
import { ymd } from "../time";
import { erasureHashOf, executeErasure, finishStorageCleanup } from "./erasure";

const MONTH_SQL = (n: number) => sql.raw(`interval '${Math.max(1, Math.floor(n))} months'`);

export type Candidates = { items: RetentionItem[]; summary: { conversations: { contacts: number; messages: number }; leads: { contacts: number }; waivers: { waivers: number; contacts: number } } };

/** Everything older than the rules at `now`. Pure reads. */
export async function findRetentionCandidates(now: Date, cfgIn?: Partial<ReturnType<typeof normalizeRetention>>): Promise<Candidates> {
  const cfg = normalizeRetention({ ...(await getSetting("data.retention")), ...cfgIn });
  const at = now.toISOString();
  const items: RetentionItem[] = [];

  // leads: nothing financial, no visits, no orders, silent for N months
  const leadRows = (await db().execute(sql`
    select c.id, c.last_activity_at as since from contacts c
    where c.last_activity_at + ${MONTH_SQL(cfg.leadsMonths)} <= ${at}::timestamptz
      and c.created_at + ${MONTH_SQL(cfg.leadsMonths)} <= ${at}::timestamptz
      and not exists (select 1 from orders o where o.contact_id = c.id)
      and not exists (select 1 from payments p where p.contact_id = c.id)
      and not exists (select 1 from bookings b where b.contact_id = c.id)
      and not exists (select 1 from passes ps where ps.contact_id = c.id)
      and not exists (select 1 from deals d where d.contact_id = c.id and d.status = 'open')
      and not exists (select 1 from quotes q join orders o2 on o2.id = q.order_id where o2.contact_id = c.id)
      and not exists (select 1 from tasks t where t.contact_id = c.id and t.status not in ('done','cancelled'))
    order by c.last_activity_at limit 500`)) as unknown as { id: string; since: Date }[];
  const erased = new Set((await db().select({ h: schema.erasureLedger.idHash }).from(schema.erasureLedger)).map((r) => r.h));
  const leads = leadRows.filter((r) => !erased.has(erasureHashOf(r.id)));
  for (const r of leads) items.push({ rule: "leads", contactId: r.id, since: new Date(r.since).toISOString() });
  const leadIds = new Set(leads.map((r) => r.id));

  // conversations: no orders / payments / passes / visit after the cutoff; last message older than the cutoff
  const convRows = (await db().execute(sql`
    select cv.contact_id as id, max(cv.last_message_at) as since,
           (select count(*)::int from messages m join conversations c2 on c2.id = m.conversation_id where c2.contact_id = cv.contact_id) as messages
    from conversations cv
    where exists (select 1 from contacts c where c.id = cv.contact_id)
      and not exists (select 1 from orders o where o.contact_id = cv.contact_id)
      and not exists (select 1 from payments p where p.contact_id = cv.contact_id)
      and not exists (select 1 from passes ps where ps.contact_id = cv.contact_id)
      and not exists (select 1 from bookings b where b.contact_id = cv.contact_id and b.starts_at + ${MONTH_SQL(cfg.conversationsMonths)} > ${at}::timestamptz)
    group by cv.contact_id
    having max(cv.last_message_at) + ${MONTH_SQL(cfg.conversationsMonths)} <= ${at}::timestamptz
    order by max(cv.last_message_at) limit 500`)) as unknown as { id: string; since: Date; messages: number }[];
  let messages = 0, convContacts = 0;
  for (const r of convRows) {
    if (leadIds.has(r.id)) continue;
    items.push({ rule: "conversations", contactId: r.id, since: new Date(r.since).toISOString() });
    messages += r.messages; convContacts++;
  }

  // waivers: details wiped N months after the last visit (or the signature)
  const wRows = await dueWaivers(now, cfg.waiversMonths);
  for (const w of wRows) items.push({ rule: "waivers", contactId: w.contactId, since: w.since.toISOString() });
  return {
    items,
    summary: { conversations: { contacts: convContacts, messages }, leads: { contacts: leads.length }, waivers: { waivers: wRows.length, contacts: new Set(wRows.map((w) => w.contactId)).size } },
  };
}

async function dueWaivers(now: Date, months: number): Promise<{ id: string; contactId: string; since: Date }[]> {
  const rows = (await db().execute(sql`
    select w.id, w.contact_id, greatest(w.signed_at,
        coalesce((select max(b.starts_at) from bookings b where b.contact_id = w.contact_id and b.status = 'attended'), w.signed_at),
        coalesce((select c.last_visit_at from contacts c where c.id = w.contact_id), w.signed_at)) as since
    from waivers w
    where w.purged_at is null
      and greatest(w.signed_at,
        coalesce((select max(b.starts_at) from bookings b where b.contact_id = w.contact_id and b.status = 'attended'), w.signed_at),
        coalesce((select c.last_visit_at from contacts c where c.id = w.contact_id), w.signed_at)) + ${MONTH_SQL(months)} <= ${now.toISOString()}::timestamptz
    order by since limit 1000`)) as unknown as { id: string; contact_id: string; since: Date }[];
  return rows.map((r) => ({ id: r.id, contactId: r.contact_id, since: new Date(r.since) }));
}

export const retentionFingerprint = (items: RetentionItem[], rules: unknown) =>
  createHash("sha1").update(JSON.stringify([Object.entries((rules ?? {}) as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)), items.map((i) => `${i.rule}:${i.contactId}`).sort()])).digest("hex").slice(0, 16);

export type ReportResult = { status: "empty" | "created" | "refreshed" | "exists" | "disabled"; report: RetentionReport | null; approval?: ApprovalResult };

const words = (n: number, one: string, few: string, many: string) => `${n} ${n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many}`;

/**
 * The daily dry run. Never deletes. One report per Riga day; a report still waiting for the owner is refreshed instead of stacked.
 * Returns `empty` when nothing is due (no row, no approval).
 */
export async function buildRetentionReport(now = new Date(), opts: { actor?: Actor } = {}): Promise<ReportResult> {
  const cfg = normalizeRetention(await getSetting("data.retention"));
  if (!cfg.enabled) return { status: "disabled", report: null };
  await syncRetentionReports();
  const cand = await findRetentionCandidates(now);
  const R = schema.retentionReports;
  const day = ymd(now);
  const [pending] = await db().select().from(R).where(eq(R.status, "pending")).limit(1);
  if (!cand.items.length) return { status: "empty", report: null };
  const rules = { conversationsMonths: cfg.conversationsMonths, leadsMonths: cfg.leadsMonths, waiversMonths: cfg.waiversMonths };
  const [sameDay] = await db().select().from(R).where(eq(R.runDay, day));
  if (sameDay && sameDay.status !== "pending") return { status: "exists", report: sameDay };
  if (sameDay && retentionFingerprint(sameDay.items, sameDay.rules) === retentionFingerprint(cand.items, rules)) return { status: "exists", report: sameDay };

  const result = await withTx(async (tx) => {
    let report: RetentionReport;
    let status: ReportResult["status"];
    const target = pending ?? sameDay;
    if (target && target.status === "pending") {
      [report] = await tx.update(R).set({ runDay: day, rules, summary: cand.summary, items: cand.items }).where(eq(R.id, target.id)).returning();
      status = "refreshed";
    } else {
      [report] = await tx.insert(R).values({ runDay: day, rules, summary: cand.summary, items: cand.items }).returning();
      status = "created";
    }
    const s = cand.summary;
    const rows: [string, string][] = [];
    if (s.conversations.contacts) rows.push(["Переписка без заказов", `${words(s.conversations.contacts, "клиент", "клиента", "клиентов")}, ${words(s.conversations.messages, "сообщение", "сообщения", "сообщений")} (старше ${cfg.conversationsMonths} мес.)`]);
    if (s.leads.contacts) rows.push(["Неактивные лиды", `${words(s.leads.contacts, "карточка", "карточки", "карточек")} целиком (без активности ${cfg.leadsMonths} мес.)`]);
    if (s.waivers.waivers) rows.push(["Анкеты здоровья", `${words(s.waivers.waivers, "анкета", "анкеты", "анкет")}: ответы стираются (${cfg.waiversMonths} мес. после визита)`]);
    const approval = await requestApproval(tx, {
      kind: "data.retention", entity: { type: "retention_report", id: report.id },
      // round 6: plain words — «72 записи», no report number in the title (the report is opened from the card)
      title: `Хранение данных: к удалению ${words(cand.items.length, "запись", "записи", "записей")}`,
      summary: "Пробный просмотр: пока ничего не удалено. После вашего решения удалится только то, что в отчёте и всё ещё старше срока.",
      payload: { reportId: report.id }, risk: "high", requestedBy: null, reversible: false, business: null,
      preview: { rows, text: "Список клиентов и дат — в Настройки → Данные → Сроки хранения. Нужен код подтверждения из приложения." },
      checks: [{ label: "Пробный просмотр: ничего не удалено", ok: true }, { label: "Удаляется без возврата после одобрения", ok: true }],
      why: "Ежедневная проверка сроков хранения (правила в настройках).", entityVersion: retentionFingerprint(cand.items, rules),
    });
    await tx.update(R).set({ approvalId: approval.id }).where(eq(R.id, report.id));
    await mutate(tx, { entityType: "retention_report", entityId: report.id, action: status === "created" ? "create" : "update", actor: opts.actor ?? { kind: "system" }, changes: { items: [null, cand.items.length] } });
    await emit(tx, "data.retention_reported", { data: { reportId: report.id, contacts: s.conversations.contacts + s.leads.contacts, waivers: s.waivers.waivers }, entity: { type: "retention_report", id: report.id }, actor: opts.actor ?? { kind: "system" }, dedupeKey: `data.retention_reported:${report.id}:${retentionFingerprint(cand.items, rules)}` });
    return { status, report: { ...report, approvalId: approval.id }, approval };
  });
  if (result.approval) await deliverMany(result.approval.notificationIds).catch(() => undefined);
  return result;
}

/** Reports whose approval was rejected / expired / cancelled stop being «pending». */
export async function syncRetentionReports(): Promise<number> {
  const R = schema.retentionReports, A = schema.approvals;
  const pend = await db().select({ id: R.id, st: A.status }).from(R).innerJoin(A, eq(A.id, R.approvalId)).where(eq(R.status, "pending"));
  let n = 0;
  for (const p of pend) {
    if (p.st === "rejected" || p.st === "expired" || p.st === "cancelled" || p.st === "superseded") {
      await db().update(R).set({ status: p.st === "rejected" ? "rejected" : "expired" }).where(and(eq(R.id, p.id), eq(R.status, "pending"))); n++;
    }
  }
  return n;
}

// ------------------------------------------------------------------ execution (after the owner's approval)

export type RetentionRun = { erased: number; failed: number; messagesDeleted: number; conversationsDeleted: number; waiversPurged: number; skipped: number };

/**
 * Carry out an APPROVED report. Rechecks every item against the rules now (a client who wrote yesterday is skipped), deletes nothing
 * that is not in the report, one transaction per client. Idempotent: a second call finds nothing left.
 */
export async function executeRetentionReport(reportId: string, decidedBy: string, now = new Date()): Promise<RetentionRun> {
  const R = schema.retentionReports;
  const [rep] = await db().select().from(R).where(eq(R.id, reportId));
  if (!rep) throw new Error("Отчёт не найден");
  if (rep.status === "executed") return (rep.executed as RetentionRun) ?? { erased: 0, failed: 0, messagesDeleted: 0, conversationsDeleted: 0, waiversPurged: 0, skipped: 0 };
  const rules = normalizeRetention({ ...(await getSetting("data.retention")), ...(rep.rules as object) });
  const actor: Actor = { kind: "user", id: decidedBy };
  const now_ = await findRetentionCandidates(now, rules);
  const stillDue = new Set(now_.items.map((i) => `${i.rule}:${i.contactId}`));
  const out: RetentionRun = { erased: 0, failed: 0, messagesDeleted: 0, conversationsDeleted: 0, waiversPurged: 0, skipped: 0 };
  const ledgerIds: string[] = [];

  for (const it of rep.items) {
    if (!stillDue.has(`${it.rule}:${it.contactId}`)) { out.skipped++; continue; }
    try {
      if (it.rule === "leads") {
        const r = await withTx((tx) => executeErasure(tx, it.contactId, { actor, source: "retention", now }));
        ledgerIds.push(r.ledgerId); out.erased++;
      } else if (it.rule === "conversations") {
        await withTx(async (tx) => {
          const convs = await tx.select({ id: schema.conversations.id }).from(schema.conversations).where(eq(schema.conversations.contactId, it.contactId));
          const ids = convs.map((c) => c.id);
          if (!ids.length) return;
          const m = await tx.delete(schema.messages).where(inArray(schema.messages.conversationId, ids)).returning({ id: schema.messages.id });
          await tx.delete(schema.conversations).where(inArray(schema.conversations.id, ids));
          out.messagesDeleted += m.length; out.conversationsDeleted += ids.length;
          await mutate(tx, { entityType: "retention_report", entityId: reportId, action: "delete", actor, changes: { messages: [null, m.length], conversations: [null, ids.length] } });
        });
      } else if (it.rule === "waivers") {
        const due = (await dueWaivers(now, rules.waiversMonths)).filter((w) => w.contactId === it.contactId).map((w) => w.id);
        if (due.length) await withTx(async (tx) => {
          const W = schema.waivers;
          const done = await tx.update(W).set({ flaggedItems: null, reviewNoteEnc: null, signedName: null, ipHash: null, purgedAt: now }).where(and(inArray(W.id, due), isNull(W.purgedAt))).returning({ id: W.id });
          for (const d of done) await mutate(tx, { entityType: "waiver", entityId: d.id, action: "delete", actor, changes: { details: ["stored", "purged"] } });
          out.waiversPurged += done.length;
        });
      }
    } catch (e) {
      out.failed++;
      console.error("[retention] item failed", it.rule, e instanceof Error ? e.message.slice(0, 120) : "error");
    }
  }
  await withTx(async (tx) => {
    await tx.update(R).set({ status: "executed", executedAt: now, executed: out, decidedBy }).where(eq(R.id, reportId));
    await mutate(tx, { entityType: "retention_report", entityId: reportId, action: "status", actor, changes: { status: ["approved", "executed"], result: [null, out] } });
    await emit(tx, "data.retention_executed", { data: { reportId, erased: out.erased, messagesDeleted: out.messagesDeleted, waiversPurged: out.waiversPurged }, entity: { type: "retention_report", id: reportId }, actor, dedupeKey: `data.retention_executed:${reportId}` });
  });
  for (const id of ledgerIds) await finishStorageCleanup(id).catch(() => 0);
  return out;
}

export async function listRetentionReports(limit = 10): Promise<RetentionReport[]> {
  return db().select().from(schema.retentionReports).orderBy(sql`${schema.retentionReports.createdAt} desc`).limit(limit);
}

/** Names for the owner's screen (read live: the report itself keeps ids only). */
export async function reportContacts(items: RetentionItem[]): Promise<Map<string, { name: string; phone: string | null }>> {
  const ids = [...new Set(items.map((i) => i.contactId))].slice(0, 300);
  if (!ids.length) return new Map();
  const rows = await db().select({ id: schema.contacts.id, name: schema.contacts.name, phone: schema.contacts.phone }).from(schema.contacts).where(inArray(schema.contacts.id, ids));
  return new Map(rows.map((r) => [r.id, { name: r.name, phone: r.phone }]));
}
