/**
 * Real implementations of the ports (ports.ts) over the services that exist: 2B approvals (`@/lib/approvals`). Imported once
 * by tgpult/index.ts (so the web and the worker both get it). Digest: 2C `digestPortImpl`; pause of outbound: 2C `setPause`.
 * Nothing in this file decides anything: it maps the service's answers to the short texts of the bot.
 */
import { and, eq, sql } from "drizzle-orm";
import { ensurePostApproval } from "../approvals/posts";
import { db, schema } from "../db";
import type { Approval } from "../db/schema";
import { cancelBatch, decide, decideBatch, approvalViews, pendingApprovalsFor, setApprovalPolicy, kindSpec } from "../approvals";
import { mutate, userActor, withTx } from "../mutate";
import { setPause } from "../autopilot/pause";
import { digestPortImpl } from "../digest/port";
import { toCardModel } from "../decisions/card-model";
import { loadCapabilities } from "../decisions/access";
import { setApprovalsPort, setDigestPort, setVacationPort, type ApprovalView, type ApprovalsPort, type VacationPort } from "./ports";

const view = (a: Approval): ApprovalView => ({
  id: a.id, kind: a.kind, title: a.title, summary: a.summary || null, risk: a.risk, amountCents: a.amountCents, authorId: a.requestedBy,
  business: a.business, status: a.status, href: `/decisions?open=${a.id}`, telegramButtons: kindSpec(a.kind).telegramButtons === true,
});

export const approvalsOverService: ApprovalsPort = {
  async get(id, session) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const [a] = await db().select().from(schema.approvals).where(eq(schema.approvals.id, id));
    if (!a) return null;
    const v = view(a);
    if (!session) return v;
    // The same lines as the panel's card (03-spec §4.3): what happens after «Да», until when it can be undone, why.
    try {
      const [full] = await approvalViews(session, [a]);
      const m = toCardModel(full, { now: new Date(), caps: await loadCapabilities().catch(() => ({ adsWrite: false, messageChannel: false, instagram: { polar: false, homestory: false } })) });
      v.card = { topic: m.topic, source: m.source, effect: m.effect, undo: m.undo, why: m.why, yesLabel: m.yesLabel, deadlineLabel: m.deadlineLabel, type: m.type, external: m.external, externalHidden: m.externalHidden, risk: m.risk, manualPrimary: m.manualPrimary };
    } catch (e) { console.error("[pult] card", (e as Error).message); }
    return v;
  },
  async addComment(session, id, text, via) {
    const comment = text.trim().slice(0, 2000);
    if (!comment) return "none";
    // The proposal row is written by the decision hook (`onApprovalDecided`); the comment goes to the same columns, `feedback_to_rule` picks it up.
    const P = schema.aiProposals;
    const r = await db().update(P).set({ decisionComment: sql`case when ${P.decisionComment} is null or ${P.decisionComment} = '' then ${comment} else ${P.decisionComment} || E'\n' || ${comment} end`, feedbackState: "pending", updatedAt: new Date() })
      .where(and(eq(P.approvalId, id), sql`${P.status} not in ('shadow', 'pending')`)).returning({ id: P.id });
    if (!r.length) return "none";
    await withTx((tx) => mutate(tx, { entityType: "approval", entityId: id, actor: userActor(session.userId), changes: { comment: [null, comment] } }));
    void via;
    return "added";
  },
  async decide(session, id, decision, opts) {
    const r = await decide(session, id, decision, { via: opts.via, comment: opts.comment ?? undefined, reason: opts.reason, editedPayload: opts.editedPayload });
    if (r.outcome === "expired") return "Срок вышел: ничего не выполнено";
    if (r.outcome === "stale") return "Устарело: объект изменился, откройте в панели";
    // M3: a cabinet action that was not carried out is said so (no «Одобрено» for nothing)
    if (r.outcome === "approved" && r.settled === "failed") return "Одобрено, но не выполнено: подробности в панели";
    return r.outcome === "approved" ? "Одобрено" : "Отклонено";
  },
  async forPost(postId) {
    if (!/^[0-9a-f-]{36}$/i.test(postId)) return null;
    const find = async () => (await db().select({ id: schema.approvals.id }).from(schema.approvals)
      .where(and(eq(schema.approvals.kind, "post.publish"), eq(schema.approvals.entityType, "post"), eq(schema.approvals.entityId, postId), eq(schema.approvals.status, "pending"))))[0]?.id ?? null;
    return (await find()) ?? (await ensurePostApproval(postId)) ?? (await find());
  },
  async listGreen(session) {
    const rows = await pendingApprovalsFor(session);
    const views = await approvalViews(session, rows);
    const green = new Set(views.filter((v) => v.green).map((v) => v.id));
    return rows.filter((a) => green.has(a.id)).map(view);
  },
  async batchApprove(session, ids, opts) {
    const r = await decideBatch(session, ids, opts.via);
    return { approved: r.approved.length, skipped: r.skipped.length, batchKey: r.batchKey };
  },
  async undoBatch(session, batchKey) {
    return (await withTx((tx) => cancelBatch(tx, batchKey, userActor(session.userId)))).restored;
  },
};

/** The delegate goes to `settings.approvals.delegate` (2B); the pause of outbound messages to `autopilot.pause` (2C). */
export const vacationOverService: VacationPort = {
  async apply(session, d) {
    const parts: string[] = [];
    if (d.delegateId) {
      const delegate = { user_id: d.delegateId, until: d.to, max_cents: d.limitCents, kinds: [] as string[] };
      await setApprovalPolicy({ delegate });
      await withTx((tx) => mutate(tx, {
        entityType: "settings", entityId: "approvals.delegate", actor: userActor(session.userId),
        changes: { delegate: [null, { userId: d.delegateId, from: d.from, until: d.to, maxCents: d.limitCents, via: "telegram" }] },
      }));
      parts.push(`${d.delegateName ?? "Делегат"} решает за вас до ${d.to.slice(8, 10)}.${d.to.slice(5, 7)}${d.limitCents != null ? `, до ${Math.round(d.limitCents / 100)} €` : ""}`);
    }
    if (d.pauseOutbound) {
      await setPause({ until: d.to }, { id: session.userId });
      parts.push(`исходящие клиентам на паузе до ${d.to.slice(8, 10)}.${d.to.slice(5, 7)}`);
    }
    return parts.join("; ") || "Ничего не изменено";
  },
};

setApprovalsPort(approvalsOverService);
setDigestPort(digestPortImpl);
setVacationPort(vacationOverService);
