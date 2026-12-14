/** What the «Решения» screens read: approvals for one person as serializable views, plus failures. */
import { plainPreview, plainTitle } from "@/lib/decisions/plain-title";
import { normalizeFormatRows } from "./format-row";
import { and, desc, eq, gt, inArray, isNotNull, isNull, lte, notExists, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Session } from "@/lib/auth";
import type { Approval, Business } from "@/lib/db/schema";
import { entityHref, isEntityType, entityDef } from "@/lib/entities";
import { batchBlocker, isStale } from "./service";
import { canDecide, getApprovalPolicy, type ApprovalPolicy } from "./policy";
import { kindSpec } from "./registry";
import type { ExecState, KindEffect } from "@/lib/contracts";
import { execState, manualText } from "./exec-state";
import { loadCapabilities } from "@/lib/decisions/access";
import { postCardLine, postCardTitle, type PostNetwork } from "./post-label";

const A = schema.approvals;

export type ApprovalView = {
  id: string; kind: string; kindLabel: string; group: string; primary: string; title: string; summary: string; why: string;
  business: Business | null; risk: Approval["risk"]; status: Approval["status"];
  reversible: boolean; amountCents: number | null;
  checks: Approval["checks"]; preview: Record<string, unknown>; payload: Record<string, unknown>; editable: string[];
  entity: { type: string; id: string; label: string; href: string } | null;
  requestedBy: string | null; requestedByName: string | null; assigneeName: string | null;
  createdAt: string; expiresAt: string | null; snoozedUntil: string | null; undoUntil: string | null; batchKey: string | null;
  decidedAt: string | null; decidedByName: string | null; decidedVia: Approval["decidedVia"]; comment: string | null; rejectReason: string | null; closedReason: string | null;
  executedAt: string | null; execError: string | null;
  /** The object changed after the request: «Устарел», only «Переделать» / «Отклонить». */
  stale: boolean;
  /** May go into «Утвердить зелёные». */
  green: boolean;
  /** Why not (for the sheet's skipped list). */
  notGreenReason: string | null;
  canDecide: boolean;
  /** The person looking at it is the author (can only withdraw). */
  mine: boolean;
  /** What the action does outside the panel (batch white list, card type). */
  effect: KindEffect;
  /** Who proposed it: a person, the AI (a real model call behind it), or a rule. */
  source: { kind: "ai" | "rule" | "human"; name: string | null };
  /** What became of it after «Да» (03-spec §4.3); null while it waits for an answer. Computed, never stored. */
  exec: { state: ExecState; text: string; at: string | null } | null;
  /** За карточкой стоит «тень» ИИ (`ai_proposals.status = shadow`): владельцу не показывается. */
  shadow: boolean;
  /** Номер предложения ИИ за карточкой (`ai_proposals.id`): ссылка «Другой формат», журнал. */
  proposalId: string | null;
};

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/**
 * Round 3: the title and the line of every pending post card from the live post — «Одобрить «…»», «Карусель · LV · IG + FB» — with the
 * networks the post really goes to (the connected Instagram / Facebook of its business, as the «Когда выпустить?» window offers).
 * A card of a manual package (nothing connected) keeps its own words.
 */
async function livePostLabels(rows: Approval[]): Promise<Map<string, { title: string; summary: string; networks: PostNetwork[] }>> {
  const out = new Map<string, { title: string; summary: string; networks: PostNetwork[] }>();
  const mine = rows.filter((r) => r.status === "pending" && r.kind === "post.publish" && r.entityType === "post" && r.entityId && /^[0-9a-f-]{36}$/i.test(r.entityId));
  if (!mine.length) return out;
  const P = schema.posts;
  const posts = await db().select({ id: P.id, business: P.business, format: P.format, language: P.language, caption: P.caption, brief: P.brief, composition: P.composition })
    .from(P).where(inArray(P.id, [...new Set(mine.map((r) => r.entityId!))]));
  const { activeConnectionFor } = await import("@/lib/content/publish/connections");
  const { postName } = await import("./describe");
  const nets = new Map<string, PostNetwork[]>();
  for (const b of new Set(posts.map((p) => p.business))) {
    const on: PostNetwork[] = [];
    for (const n of ["instagram", "facebook"] as const) if (await activeConnectionFor(b, n).catch(() => null)) on.push(n);
    nets.set(b, on);
  }
  const byId = new Map(posts.map((p) => [p.id, p]));
  for (const r of mine) {
    const p = byId.get(r.entityId!);
    const networks = p ? nets.get(p.business) ?? [] : [];
    if (!p || !networks.length || (r.preview as { origin?: unknown }).origin === "video") continue;
    out.set(r.id, { title: postCardTitle(postName(p)), summary: postCardLine({ format: p.format, language: p.language, networks }), networks });
  }
  return out;
}

/** Pending approvals that wait for this person: they may decide, assigned to them or to nobody, not snoozed. */
export async function pendingApprovalsFor(s: Session, opts: { kind?: string; business?: string; includeSnoozed?: boolean; now?: Date } = {}): Promise<Approval[]> {
  const now = opts.now ?? new Date();
  const policy = await getApprovalPolicy();
  const cond: (SQL | undefined)[] = [
    eq(A.status, "pending"),
    opts.includeSnoozed ? undefined : or(isNull(A.snoozedUntil), lte(A.snoozedUntil, now)),
    or(isNull(A.assigneeUserId), eq(A.assigneeUserId, s.userId)),
    or(isNull(A.assigneeRole), eq(A.assigneeRole, s.role)),
    opts.kind ? eq(A.kind, opts.kind) : undefined,
    opts.business === "polar" || opts.business === "homestory" ? or(isNull(A.business), eq(A.business, opts.business)) : undefined,
  ];
  const rows = await db().select().from(A).where(and(...cond)).orderBy(desc(A.createdAt)).limit(400);
  return rows.filter((a) => (!a.business || s.businesses.includes(a.business)) && canDecide(policy, s, a, now));
}

export async function pendingApprovalCount(s: Session, business?: string): Promise<number> {
  return (await pendingApprovalsFor(s, { business })).length;
}

const RISK_RANK = { high: 0, medium: 1, low: 2 } as const;

/** Urgent first: nearest expiry among the red/yellow, then the rest. */
export function sortApprovals<T extends Pick<Approval, "risk" | "expiresAt" | "createdAt">>(rows: T[]): T[] {
  return [...rows].sort((a, b) => RISK_RANK[a.risk] - RISK_RANK[b.risk]
    || (a.expiresAt?.getTime() ?? Infinity) - (b.expiresAt?.getTime() ?? Infinity) || b.createdAt.getTime() - a.createdAt.getTime());
}

export async function approvalViews(s: Session, rows: Approval[], policy?: ApprovalPolicy, now = new Date()): Promise<ApprovalView[]> {
  if (!rows.length) return [];
  const pol = policy ?? (await getApprovalPolicy());
  const userIds = [...new Set(rows.flatMap((r) => [r.requestedBy, r.assigneeUserId, r.decidedBy]).filter((x): x is string => !!x))];
  const users = userIds.length ? await db().select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(inArray(schema.users.id, userIds)) : [];
  const name = new Map(users.map((u) => [u.id, u.name]));
  // Facts for ExecState of the approved ones: delivery time of a post, a manual package, the «Отправить вручную» task of a reply.
  const approvedIds = rows.filter((r) => r.status === "approved").map((r) => r.id);
  const deliveries = approvedIds.length ? await db().select({ approvalId: schema.publicationDeliveries.approvalId, at: schema.publicationDeliveries.scheduledAt, channel: schema.publicationDeliveries.channel, status: schema.publicationDeliveries.status })
    .from(schema.publicationDeliveries).where(inArray(schema.publicationDeliveries.approvalId, approvedIds)) : [];
  const msgIds = rows.filter((r) => r.status === "approved" && r.kind === "message.send").map((r) => r.id);
  const outbox = msgIds.length ? await db().select({ k: schema.tasks.refKey, done: schema.tasks.done }).from(schema.tasks).where(inArray(schema.tasks.refKey, msgIds.map((i) => `msg:${i}`))) : [];
  // Предложения ИИ за карточками: статус исполнения точнее строки решения (окно отмены, откат, ручной шаг), «тень» скрыта.
  const props = await db().select({ id: schema.aiProposals.id, approvalId: schema.aiProposals.approvalId, status: schema.aiProposals.status, undoUntil: schema.aiProposals.undoUntil, executedAt: schema.aiProposals.executedAt, blockedReason: schema.aiProposals.blockedReason, updatedAt: schema.aiProposals.updatedAt })
    .from(schema.aiProposals).where(inArray(schema.aiProposals.approvalId, rows.map((r) => r.id)));
  const propOf = new Map(props.filter((p) => p.approvalId).map((p) => [p.approvalId as string, p]));
  const caps = approvedIds.length ? await loadCapabilities().catch(() => null) : null;
  const posts = await livePostLabels(rows);
  // round 8: the plan card reads «Предложения ИИ: N на {даты}» from the live proposals (the block under the calendar)
  const plans = await (await import("@/lib/content/d/plan-proposals")).planCardLabels(rows).catch(() => new Map<string, { title: string; summary: string }>());
  return Promise.all(rows.map(async (a): Promise<ApprovalView> => {
    const spec = kindSpec(a.kind);
    const pending = a.status === "pending";
    const stale = pending ? await isStale(a) : false;
    const blocker = pending ? await batchBlocker(a, s, pol, now) : "уже решено";
    let entity: ApprovalView["entity"] = null;
    if (a.entityType && a.entityId && isEntityType(a.entityType)) {
      let href = "/decisions";
      try { href = entityHref(a.entityType, a.entityId); } catch { /* keep */ }
      entity = { type: a.entityType, id: a.entityId, label: entityDef(a.entityType).label, href };
    }
    const dl = deliveries.filter((d) => d.approvalId === a.id);
    const queued = dl.filter((d) => d.status === "queued" || d.status === "preparing" || d.status === "media_ready").map((d) => d.at).filter((x): x is Date => !!x).sort((x, y) => x.getTime() - y.getTime())[0] ?? null;
    const manualPkg = dl.some((d) => d.channel.startsWith("manual") && d.status !== "published" && d.status !== "cancelled");
    const task = outbox.find((o) => o.k === `msg:${a.id}`);
    const prop = propOf.get(a.id);
    const manual = a.kind === "message.send" && !caps?.messageChannel ? { text: manualText(a.kind), done: !!task?.done }
      : a.kind === "post.publish" && manualPkg ? { text: manualText(a.kind), done: false } : null;
    const exec = execState({ kind: a.kind, status: a.status, stale, decidedAt: a.decidedAt, undoUntil: a.undoUntil, executedAt: a.executedAt, execError: a.execError, closedReason: a.closedReason,
      rejectReason: a.rejectReason, reversible: a.reversible === "yes", scheduledAt: queued, manual,
      proposal: prop ? { status: prop.status, undoUntil: prop.undoUntil, executedAt: prop.executedAt, error: prop.status === "failed" ? prop.blockedReason : null, at: prop.updatedAt } : null }, now);
    return {
      id: a.id, kind: a.kind, kindLabel: spec.label, group: spec.group, primary: spec.primary,
      // round 3: a post card reads from the live post in the glossary words (an old card said «Опубликовать «…» в Instagram»)
      // round 6: stored texts in plain words («2FA», «отчёт №1», «72 позиции», «КП» → plain-title.ts)
      title: posts.get(a.id)?.title ?? plans.get(a.id)?.title ?? plainTitle(a.title), summary: posts.get(a.id)?.summary ?? plans.get(a.id)?.summary ?? plainTitle(a.summary ?? ""), why: a.why,
      business: a.business, risk: a.risk, status: a.status, reversible: a.reversible === "yes", amountCents: a.amountCents,
      checks: a.checks, preview: { ...plainPreview(a.preview ?? {}), ...(Array.isArray(a.preview?.rows) ? { rows: normalizeFormatRows(plainPreview(a.preview).rows as never) } : {}), ...(posts.get(a.id) ? { networks: posts.get(a.id)!.networks } : {}) }, payload: { ...a.payload, ...(a.editedPayload ?? {}) }, editable: spec.editable ?? [], entity,
      requestedBy: a.requestedBy, requestedByName: a.requestedBy ? name.get(a.requestedBy) ?? null : null, assigneeName: a.assigneeUserId ? name.get(a.assigneeUserId) ?? null : null,
      createdAt: a.createdAt.toISOString(), expiresAt: iso(a.expiresAt), snoozedUntil: iso(a.snoozedUntil), undoUntil: iso(a.undoUntil), batchKey: a.batchKey,
      decidedAt: iso(a.decidedAt), decidedByName: a.decidedBy ? name.get(a.decidedBy) ?? null : null, decidedVia: a.decidedVia, comment: a.comment, rejectReason: a.rejectReason,
      closedReason: a.closedReason, executedAt: iso(a.executedAt), execError: a.execError,
      stale, green: pending && !blocker && !stale, notGreenReason: blocker, canDecide: pending && !stale && canDecide(pol, s, a, now), mine: !!a.requestedBy && a.requestedBy === s.userId,
      effect: spec.effect,
      source: a.requestedBy ? { kind: "human", name: name.get(a.requestedBy) ?? null } : a.aiRunId ? { kind: "ai", name: null } : { kind: "rule", name: null },
      exec: exec ? { state: exec.state, text: exec.text, at: exec.at ? exec.at.toISOString() : null } : null,
      shadow: prop?.status === "shadow", proposalId: prop?.id ?? null,
    };
  }));
}

/** Decided in the last 30 days (for «Решено»). */
export async function decidedApprovals(s: Session, now = new Date(), opts: { kind?: string; business?: string } = {}): Promise<Approval[]> {
  const since = new Date(now.getTime() - 30 * 86_400_000);
  const rows = await db().select().from(A)
    .where(and(inArray(A.status, ["approved", "rejected"]), isNotNull(A.decidedAt), gt(A.decidedAt, since), opts.kind ? eq(A.kind, opts.kind) : undefined,
      opts.business === "polar" || opts.business === "homestory" ? or(isNull(A.business), eq(A.business, opts.business)) : undefined))
    .orderBy(desc(A.decidedAt)).limit(100);
  return rows.filter((a) => !a.business || s.businesses.includes(a.business));
}

/** «Истекло» (with the reason) in the last 30 days. */
export async function expiredApprovals(s: Session, now = new Date(), opts: { kind?: string; business?: string } = {}): Promise<Approval[]> {
  const since = new Date(now.getTime() - 30 * 86_400_000);
  const rows = await db().select().from(A)
    .where(and(eq(A.status, "expired"), isNotNull(A.decidedAt), gt(A.decidedAt, since), opts.kind ? eq(A.kind, opts.kind) : undefined,
      opts.business === "polar" || opts.business === "homestory" ? or(isNull(A.business), eq(A.business, opts.business)) : undefined))
    .orderBy(desc(A.decidedAt)).limit(100);
  return rows.filter((a) => !a.business || s.businesses.includes(a.business));
}

/** Approved by a batch and not yet carried out — the «Отменить пакет» banner. */
export async function openBatches(s: Session, now = new Date()): Promise<{ batchKey: string; count: number; undoUntil: Date }[]> {
  const rows = await db().select({ batchKey: A.batchKey, n: sql<number>`count(*)::int`, until: sql<Date>`max(${A.undoUntil})` }).from(A)
    .where(and(eq(A.status, "approved"), isNull(A.executedAt), isNotNull(A.batchKey), gt(A.undoUntil, now), s.role === "owner" ? undefined : eq(A.decidedBy, s.userId)))
    .groupBy(A.batchKey);
  return rows.filter((r) => r.batchKey).map((r) => ({ batchKey: r.batchKey as string, count: r.n, undoUntil: new Date(r.until) }));
}

export type FailureItem = {
  id: string; source: "approval" | "event" | "run" | "delivery"; title: string; body: string; at: Date; href: string; retry: boolean;
  entity?: { type: string; id: string };
};

/** «Сбои автоматики» (owner only): failed carrying out of approvals, failed domain events, failed automation runs. */
export async function failureItems(s: Session, now = new Date()): Promise<FailureItem[]> {
  if (s.role !== "owner") return [];
  const since = new Date(now.getTime() - 7 * 86_400_000);
  const out: FailureItem[] = [];
  const apprs = await db().select().from(A).where(and(eq(A.status, "approved"), isNotNull(A.execError), isNull(A.executedAt))).orderBy(desc(A.decidedAt)).limit(50);
  for (const a of apprs) out.push({ id: `approval:${a.id}`, source: "approval", title: `Не выполнено: ${a.title}`, body: a.execError ?? "", at: a.decidedAt ?? a.createdAt, href: `/?open=${a.id}`, retry: true, entity: { type: "approval", id: a.id } });
  const ev = schema.domainEvents;
  const evs = await db().select().from(ev).where(and(isNotNull(ev.failedAt), gt(ev.failedAt, since),
    notExists(db().select({ x: sql`1` }).from(schema.auditLog).where(and(eq(schema.auditLog.entityType, "domain_event"), eq(schema.auditLog.entityId, sql`${ev.id}::text`)))))).orderBy(desc(ev.failedAt)).limit(50);
  for (const e of evs) out.push({ id: `event:${e.id}`, source: "event", title: `Сбой обработки: ${e.name}`, body: e.error ?? "", at: e.failedAt ?? e.occurredAt, href: "/autopilot", retry: true });
  // automation_runs arrives with package 2A; absent in older databases.
  try {
    const rows = (await db().execute(sql`select id, rule_key, entity_type, entity_id, error, finished_at, started_at from automation_runs where status = 'failed' and coalesce(finished_at, started_at) > ${since} order by coalesce(finished_at, started_at) desc limit 50`)) as unknown as { id: string; rule_key: string; entity_type: string | null; entity_id: string | null; error: string | null; finished_at: Date | null; started_at: Date }[];
    for (const r of rows) out.push({ id: `run:${r.id}`, source: "run", title: `Не выполнился процесс «${r.rule_key}»`, body: r.error ?? "", at: new Date(r.finished_at ?? r.started_at), href: "/autopilot", retry: false, entity: r.entity_type && r.entity_id ? { type: r.entity_type, id: r.entity_id } : undefined });
  } catch { /* table does not exist yet */ }
  // Package E: publications whose outcome is unknown (until a person reconciles) and failed ones of the last 7 days.
  const dl = schema.publicationDeliveries;
  const dels = await db().select().from(dl).where(or(eq(dl.status, "unknown"), and(eq(dl.status, "failed"), gt(dl.finishedAt, since)))).orderBy(desc(dl.finishedAt)).limit(50);
  for (const d of dels) {
    if (d.errorCode === "cancelled" || d.errorCode === "connection_revoked") continue;
    out.push({
      id: `delivery:${d.id}`, source: "delivery", at: d.finishedAt ?? d.createdAt, href: `/content/posts/${d.postId}`, retry: false, entity: { type: "publication_delivery", id: d.id },
      title: d.status === "unknown" ? "Итог публикации неизвестен: сверьте вручную" : "Публикация не удалась",
      body: `${d.channel}${d.format === "story" ? " · сторис" : ""}: ${d.error ?? d.errorCode ?? ""}`.slice(0, 300),
    });
  }
  return out.sort((a, b) => b.at.getTime() - a.at.getTime());
}
