/**
 * Journal of client requests (export / erasure / restriction): date received, the 30-day term (Art. 12(3)), status, who did it,
 * and a reminder task 5 days before the term. The request itself arrives by e-mail or messenger; the owner logs it by hand.
 */
import { and, asc, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import { addDays } from "date-fns";
import { db, schema } from "../db";
import type { DataRequest, DataRequestChannel, DataRequestKind, DataRequestStatus } from "../db/schema/data";
import { DATA_REQUEST_CHANNELS, DATA_REQUEST_KINDS } from "../db/schema/data";
import { createTask, setTaskStatus } from "../crm/tasks";
import { ownerIds } from "../engine/consumers";
import { emit, mutate, withTx, type Actor, type Tx } from "../mutate";
import { getSetting } from "../settings";
import { dm } from "../time";
import { REQUEST_KIND_LABEL } from "./entity-defs";
import { executeErasure, finishStorageCleanup, ErasureError } from "./erasure";

export class DataRequestError extends Error {
  httpStatus = 422;
}
const DAY = 86_400_000;

export type NewRequest = {
  kind: DataRequestKind;
  contactId?: string | null;
  channel?: DataRequestChannel;
  receivedAt?: Date;
  note?: string;
  identityChecked?: boolean;
  actor: Actor;
};

export const requestLabel = (r: Pick<DataRequest, "number">) => `З-${r.number}`;

async function ensureReminder(tx: Tx, r: DataRequest, actor: Actor): Promise<string | null> {
  if (r.reminderTaskId || r.status === "done" || r.status === "rejected") return r.reminderTaskId;
  const cfg = await getSetting("data.retention");
  const owners = await ownerIds();
  const now = new Date();
  const due = new Date(Math.max(now.getTime(), r.dueAt.getTime() - cfg.reminderDays * DAY));
  const refKey = `data_request:${r.id}:reminder`;
  const [have] = await tx.select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.refKey, refKey)).limit(1);
  if (have) {
    await tx.update(schema.dataRequests).set({ reminderTaskId: have.id }).where(eq(schema.dataRequests.id, r.id));
    return have.id;
  }
  const task = await createTask(tx, {
    title: `Запрос клиента ${requestLabel(r)} (${REQUEST_KIND_LABEL[r.kind].toLowerCase()}): ответить до ${dm(r.dueAt)}`,
    description: "Срок по закону — один месяц со дня получения. Откройте «Настройки → Данные → Запросы клиентов».",
    dueAt: due, remindAt: due, priority: "high", assigneeId: owners[0] ?? null, refKey: `data_request:${r.id}:reminder`,
    subjectType: "data_request", subjectId: r.id,
  }, actor);
  await tx.update(schema.dataRequests).set({ reminderTaskId: task.id }).where(eq(schema.dataRequests.id, r.id));
  return task.id;
}

export async function createDataRequest(tx: Tx, i: NewRequest): Promise<DataRequest> {
  if (!(DATA_REQUEST_KINDS as readonly string[]).includes(i.kind)) throw new DataRequestError("Неизвестный вид запроса.");
  const channel = i.channel ?? "email";
  if (!(DATA_REQUEST_CHANNELS as readonly string[]).includes(channel)) throw new DataRequestError("Неизвестный канал запроса.");
  if (i.contactId) {
    const [c] = await tx.select({ id: schema.contacts.id }).from(schema.contacts).where(eq(schema.contacts.id, i.contactId));
    if (!c) throw new DataRequestError("Клиент не найден.");
  }
  const cfg = await getSetting("data.retention");
  const receivedAt = i.receivedAt ?? new Date();
  if (receivedAt.getTime() > Date.now() + DAY) throw new DataRequestError("Дата получения не может быть в будущем.");
  const dueAt = addDays(receivedAt, cfg.requestDays);
  const [row] = await tx.insert(schema.dataRequests).values({
    kind: i.kind, contactId: i.contactId ?? null, channel, receivedAt, dueAt, note: (i.note ?? "").trim().slice(0, 500),
    identityChecked: !!i.identityChecked, createdBy: i.actor.kind === "user" ? i.actor.id ?? null : null,
  }).returning();
  await mutate(tx, { entityType: "data_request", entityId: row.id, action: "create", actor: i.actor, changes: { kind: [null, row.kind], dueAt: [null, dueAt.toISOString()] } });
  await emit(tx, "data.request_received", { data: { requestId: row.id, kind: row.kind, dueAt: dueAt.toISOString() }, entity: { type: "data_request", id: row.id }, actor: i.actor, dedupeKey: `data.request_received:${row.id}` });
  await ensureReminder(tx, row, i.actor);
  const [fresh] = await tx.select().from(schema.dataRequests).where(eq(schema.dataRequests.id, row.id));
  return fresh;
}

export type RequestPatch = { status?: DataRequestStatus; identityChecked?: boolean; note?: string };

export async function updateDataRequest(tx: Tx, id: string, p: RequestPatch, actor: Actor): Promise<DataRequest> {
  const [r] = await tx.select().from(schema.dataRequests).where(eq(schema.dataRequests.id, id)).for("update");
  if (!r) throw new DataRequestError("Запрос не найден.");
  if (r.status === "done" && r.kind === "erase" && p.status && p.status !== "done") throw new DataRequestError("Стирание выполнено: статус менять нельзя.");
  const now = new Date();
  const set: Partial<typeof schema.dataRequests.$inferInsert> = { updatedAt: now };
  const changes: Record<string, [unknown, unknown]> = {};
  if (p.status && p.status !== r.status) {
    if (!["received", "in_progress", "done", "rejected"].includes(p.status)) throw new DataRequestError("Неизвестный статус.");
    // «Выполнен» for an erasure comes only from the approved run (`runErasureRequest`), not from a click.
    if (p.status === "done" && r.kind === "erase" && !r.closedAt) throw new DataRequestError("Стирание отмечается выполненным само, после решения владельца в «Решениях».");
    set.status = p.status; changes.status = [r.status, p.status];
    if (p.status === "done" || p.status === "rejected") { set.closedAt = now; set.handledBy = actor.kind === "user" ? actor.id ?? null : null; }
    else { set.closedAt = null; }
  }
  if (p.identityChecked !== undefined && p.identityChecked !== r.identityChecked) { set.identityChecked = p.identityChecked; changes.identityChecked = [r.identityChecked, p.identityChecked]; }
  if (p.note !== undefined && p.note !== r.note) { set.note = p.note.trim().slice(0, 500); changes.note = [null, "изменена"]; }
  if (!Object.keys(changes).length) return r;
  const [row] = await tx.update(schema.dataRequests).set(set).where(eq(schema.dataRequests.id, id)).returning();
  await mutate(tx, { entityType: "data_request", entityId: id, actor, changes, action: "update" });
  if (row.reminderTaskId && (row.status === "done" || row.status === "rejected")) await setTaskStatus(tx, row.reminderTaskId, "done", actor, { onlyIfOpen: true });
  else if (!row.reminderTaskId) await ensureReminder(tx, row, actor);
  return row;
}

export type RequestView = DataRequest & { label: string; overdue: boolean; daysLeft: number; contactName: string | null };

export async function listDataRequests(now = new Date()): Promise<RequestView[]> {
  const R = schema.dataRequests;
  const rows = await db().select({ r: R, name: schema.contacts.name }).from(R).leftJoin(schema.contacts, eq(schema.contacts.id, R.contactId)).orderBy(sql`case when ${R.status} in ('done','rejected') then 1 else 0 end`, asc(R.dueAt));
  return rows.map(({ r, name }) => ({
    ...r, label: requestLabel(r), contactName: name ?? null,
    overdue: r.status !== "done" && r.status !== "rejected" && r.dueAt < now,
    daysLeft: Math.ceil((r.dueAt.getTime() - now.getTime()) / DAY),
  }));
}

/** Requests that are open and have no reminder yet (settings changed, old rows) → create; closed ones → close the task. Idempotent. */
export async function syncRequestReminders(actor: Actor = { kind: "system" }): Promise<number> {
  const R = schema.dataRequests;
  const open = await db().select().from(R).where(and(inArray(R.status, ["received", "in_progress"]), isNull(R.reminderTaskId)));
  let n = 0;
  for (const r of open) { await withTx((tx) => ensureReminder(tx, r, actor)); n++; }
  const closed = await db().select().from(R).where(and(inArray(R.status, ["done", "rejected"]), sql`${R.reminderTaskId} is not null`, lte(R.updatedAt, new Date())));
  for (const r of closed) await withTx((tx) => setTaskStatus(tx, r.reminderTaskId!, "done", actor, { onlyIfOpen: true }));
  return n;
}

// ------------------------------------------------------------------ erasure run (after the approval)

/**
 * Carry out the approved erasure of a request. Called by the `data.delete` kind after the owner's decision. In one transaction:
 * the erasure itself, the request marked done with counts, the reminder closed, the event. Files go after the commit.
 */
export async function runErasureRequest(requestId: string, decidedBy: string): Promise<{ counts: Record<string, number>; contactStays: boolean }> {
  const out = await withTx(async (tx) => {
    const [r] = await tx.select().from(schema.dataRequests).where(eq(schema.dataRequests.id, requestId)).for("update");
    if (!r || r.kind !== "erase" || !r.contactId) throw new ErasureError("Запрос на стирание не найден.", "not_found");
    if (r.status === "done") throw new ErasureError("Этот запрос уже выполнен.", "already");
    const [a] = r.approvalId ? await tx.select({ payload: schema.approvals.payload }).from(schema.approvals).where(eq(schema.approvals.id, r.approvalId)) : [];
    const force = (a?.payload as { force?: boolean } | undefined)?.force === true;
    const actor: Actor = { kind: "user", id: decidedBy };
    const res = await executeErasure(tx, r.contactId, { actor, force, requestNumber: r.number, requestId: r.id, source: "request" });
    const now = new Date();
    await tx.update(schema.dataRequests).set({ status: "done", closedAt: now, handledBy: decidedBy, updatedAt: now, result: { counts: res.counts, contactStays: res.contactStays, forced: force } }).where(eq(schema.dataRequests.id, r.id));
    if (r.reminderTaskId) await setTaskStatus(tx, r.reminderTaskId, "done", actor, { onlyIfOpen: true });
    await emit(tx, "data.erased", { data: { requestId: r.id, contactStays: res.contactStays, steps: Object.keys(res.counts).length }, entity: { type: "data_request", id: r.id }, actor, dedupeKey: `data.erased:${r.id}` });
    return res;
  });
  await finishStorageCleanup(out.ledgerId).catch(() => 0);
  return { counts: out.counts, contactStays: out.contactStays };
}
