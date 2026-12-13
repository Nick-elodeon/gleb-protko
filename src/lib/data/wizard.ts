/**
 * Services behind the «Данные клиента» screen: ask for the erasure (approval `data.delete`), withdraw every consent, the «не
 * обрабатывать ИИ» flag, and the one overview the page draws (consents + AI flag + plan + requests of this client).
 */
import { and, desc, eq } from "drizzle-orm";
import { db, schema } from "../db";
import { HttpError, type Session } from "../auth";
import { can } from "../auth/can";
import { requestApproval } from "../approvals/service";
import { deliverMany } from "../notify";
import { CONSENT_PURPOSES, type ConsentPurpose } from "../db/schema/consent";
import { consentOverview, revokeConsent } from "../consent/service";
import { mutate, userActor, withTx } from "../mutate";
import { createDataRequest, requestLabel } from "./requests";
import { ErasureError, planErasure, planFingerprint, type ErasurePlan } from "./erasure";

export function assertDataManager(s: Session) {
  if (!can(s, "data.manage")) throw new HttpError(403, "Данными клиентов управляет только владелец.");
}

/**
 * Ask for the erasure. Refuses (409, code `blockers`) while there are active orders, a debt or future visits, unless `force`
 * (the owner ticked «понимаю последствия»). Creates the request in the journal when none is given. The approval is decided by the
 * owner in «Решения» (step-up); nothing is deleted here.
 */
export async function requestErasure(s: Session, p: { contactId: string; force?: boolean; requestId?: string | null }): Promise<{ approvalId: string; requestId: string; plan: ErasurePlan }> {
  assertDataManager(s);
  const plan = await planErasure(p.contactId);
  if (plan.alreadyErased) throw new ErasureError("Данные этого клиента уже стёрты.", "already");
  if (plan.blockers.length && !p.force) throw new ErasureError(`Стереть пока нельзя без явного подтверждения. ${plan.blockers.map((b) => b.text).join(" ")}`, "blockers");
  const stamp = planFingerprint(plan);
  const out = await withTx(async (tx) => {
    let req = p.requestId ? (await tx.select().from(schema.dataRequests).where(eq(schema.dataRequests.id, p.requestId)))[0] : undefined;
    if (p.requestId && (!req || req.kind !== "erase" || (req.contactId && req.contactId !== p.contactId))) throw new ErasureError("Запрос не подходит: нужен запрос на стирание этого клиента.", "bad_request");
    if (!req) req = await createDataRequest(tx, { kind: "erase", contactId: p.contactId, channel: "other", note: "Создан из мастера «Данные клиента» по решению владельца.", identityChecked: true, actor: userActor(s.userId) });
    else if (!req.contactId) { [req] = await tx.update(schema.dataRequests).set({ contactId: p.contactId }).where(eq(schema.dataRequests.id, req.id)).returning(); }
    if (req.status === "done") throw new ErasureError("Этот запрос уже выполнен.", "already");
    const rows: [string, string][] = plan.steps.filter((x) => x.count > 0 && !x.stays && x.key !== "contact").map((x) => [x.label, String(x.count)]);
    const stays = plan.steps.filter((x) => x.count > 0 && x.stays).map((x) => `${x.label}: ${x.count}`);
    const approval = await requestApproval(tx, {
      kind: "data.delete", entity: { type: "data_request", id: req.id },
      title: `Стереть данные клиента (запрос ${requestLabel(req)})`,
      summary: `Необратимо. Удалится: ${rows.map((r) => `${r[0].toLowerCase()} ${r[1]}`).join(", ") || "почти ничего"}. Останется без личных данных: ${stays.join("; ") || "ничего"}.`,
      payload: { requestId: req.id, contactId: p.contactId, force: !!p.force, requestNumber: req.number },
      risk: "high", requestedBy: null, reversible: false, business: null, entityVersion: stamp,
      preview: { rows: [...rows, ...stays.map((x): [string, string] => ["Остаётся", x])], text: plan.blockers.length ? `Подтверждено владельцем несмотря на: ${plan.blockers.map((b) => b.text).join(" ")}` : "Клиент называется в карточке «Клиент №…» после стирания." },
      checks: [
        { label: "Пробный просмотр показан владельцу", ok: true },
        { label: plan.blockers.length ? "Активные заказы или долг: подтверждено вручную" : "Активных заказов и долга нет", ok: !plan.blockers.length || !!p.force },
        { label: "Финансовые документы остаются без имени и контактов", ok: true },
      ],
      why: "Запрос клиента по Art. 17 GDPR. Финансовые документы хранятся по закону о бухгалтерском учёте.",
    });
    await tx.update(schema.dataRequests).set({ approvalId: approval.id, status: req.status === "received" ? "in_progress" : req.status, updatedAt: new Date() }).where(eq(schema.dataRequests.id, req.id));
    await mutate(tx, { entityType: "data_request", entityId: req.id, actor: userActor(s.userId), changes: { approval: [null, "запрошено"], force: [null, !!p.force] } });
    return { approval, requestId: req.id };
  });
  await deliverMany(out.approval.notificationIds).catch(() => undefined);
  return { approvalId: out.approval.id, requestId: out.requestId, plan };
}

/** «Отозвать согласие»: every purpose that is on goes to withdrawn (journal rows with the source «staff»). Returns how many. */
export async function withdrawAllConsents(s: Session, contactId: string, note?: string): Promise<number> {
  assertDataManager(s);
  return withTx(async (tx) => {
    const state = await consentOverview(contactId);
    let n = 0;
    for (const purpose of CONSENT_PURPOSES as readonly ConsentPurpose[]) {
      const row = state.rows.find((r) => r.purpose === purpose);
      if (!row || row.status !== "granted") continue;
      const r = await revokeConsent(tx, contactId, { purpose, channel: row.channel, source: "staff", textVersion: "data-wizard", evidence: note ? { note: note.slice(0, 300) } : {}, actor: userActor(s.userId) });
      if (r.changed) n++;
    }
    return n;
  });
}

/** The flag «не обрабатывать ИИ»: `contacts.profile.no_ai` (every AI run with this client goes manual). */
export async function setNoAi(s: Session, contactId: string, on: boolean): Promise<void> {
  assertDataManager(s);
  await withTx(async (tx) => {
    const [c] = await tx.select({ profile: schema.contacts.profile }).from(schema.contacts).where(eq(schema.contacts.id, contactId)).for("update");
    if (!c) throw new HttpError(404, "Клиент не найден");
    const before = (c.profile as { no_ai?: boolean }).no_ai === true;
    if (before === on) return;
    await tx.update(schema.contacts).set({ profile: { ...(c.profile as object), no_ai: on } }).where(eq(schema.contacts.id, contactId));
    await mutate(tx, { entityType: "contact", entityId: contactId, actor: userActor(s.userId), changes: { "profile.no_ai": [before, on] } });
  });
}

export type WizardOverview = {
  plan: ErasurePlan;
  consents: Awaited<ReturnType<typeof consentOverview>>["rows"];
  noAi: boolean;
  waivers: number;
  requests: { id: string; label: string; kind: string; status: string; dueAt: Date; approvalId: string | null }[];
  pendingApproval: string | null;
};

export async function wizardOverview(contactId: string): Promise<WizardOverview> {
  const plan = await planErasure(contactId);
  const [c] = await db().select({ profile: schema.contacts.profile }).from(schema.contacts).where(eq(schema.contacts.id, contactId));
  const { rows } = await consentOverview(contactId);
  const reqs = await db().select().from(schema.dataRequests).where(eq(schema.dataRequests.contactId, contactId)).orderBy(desc(schema.dataRequests.receivedAt));
  const pend = reqs.find((r) => r.approvalId && r.status !== "done" && r.status !== "rejected");
  let pendingApproval: string | null = null;
  if (pend?.approvalId) {
    const [a] = await db().select({ id: schema.approvals.id, status: schema.approvals.status }).from(schema.approvals).where(and(eq(schema.approvals.id, pend.approvalId)));
    if (a?.status === "pending") pendingApproval = a.id;
  }
  return {
    plan, consents: rows, noAi: (c?.profile as { no_ai?: boolean } | undefined)?.no_ai === true, waivers: plan.steps.find((x) => x.key === "waivers")?.count ?? 0,
    requests: reqs.map((r) => ({ id: r.id, label: requestLabel(r), kind: r.kind, status: r.status, dueAt: r.dueAt, approvalId: r.approvalId })), pendingApproval,
  };
}
