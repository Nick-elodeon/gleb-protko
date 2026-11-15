/** Lab service core: loading, locking, writing one card with an audit row, lab events, the owner to hand steps to. */
import { and, desc, eq, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { db, schema } from "../db";
import type { Business, LabItem } from "../db/schema";
import type { Session } from "../auth";
import { can, assertCan } from "../auth/can";
import { NotFound, UserError } from "../crm/errors";
import { mutate, type Actor, type Changes, type Tx } from "../mutate";
import { ExperimentData, labCode, type IdeaData } from "./types";

export const L = schema.labItems;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** «E-7», «7» or a uuid → the card id. */
export async function resolveItemId(ref: string): Promise<string> {
  if (UUID.test(ref)) return ref;
  const m = /^(?:E-?)?(\d{1,9})$/i.exec(ref.trim());
  if (m) {
    const [r] = await db().select({ id: L.id }).from(L).where(eq(L.number, Number(m[1])));
    if (r) return r.id;
  }
  throw new NotFound("Карточка не найдена: возможно, её уже убрали.");
}

export async function getItem(id: string): Promise<LabItem> {
  const [r] = await db().select().from(L).where(eq(L.id, id));
  if (!r) throw new NotFound("Карточка не найдена: возможно, её уже убрали.");
  return r;
}

export async function lockItem(tx: Tx, id: string): Promise<LabItem> {
  const [r] = await tx.select().from(L).where(eq(L.id, id)).for("update");
  if (!r) throw new NotFound("Карточка не найдена: возможно, её уже убрали.");
  return r;
}

export const expData = (item: Pick<LabItem, "data">): ExperimentData => ExperimentData.parse(item.data ?? {});
export const rawData = (item: Pick<LabItem, "data">): Record<string, unknown> => (item.data && typeof item.data === "object" ? item.data : {}) as Record<string, unknown>;
export const ideaBody = (item: Pick<LabItem, "data">): string => String((item.data as Partial<IdeaData> | null)?.body ?? "");

/** Fingerprint of what an approver sees: a changed plan makes a pending approval «Устарел». */
export function itemVersion(item: Pick<LabItem, "step" | "title" | "data" | "kind">): string {
  return createHash("sha1").update(JSON.stringify([item.kind, item.step, item.title, item.data])).digest("hex").slice(0, 16);
}

/** May this person edit the card (SMM: marketing objects; staff: their own). */
export function assertWrite(session: Session, item: Pick<LabItem, "business" | "ownerId" | "createdBy">): void {
  assertCan(session, "entity.write", { type: "lab_item", business: item.business, ownerIds: { ownerId: item.ownerId, createdBy: item.createdBy } }, "Эта карточка не ваша: править её может владелец или ответственный.");
}
export const mayWrite = (session: Session, item: Pick<LabItem, "business" | "ownerId" | "createdBy">) =>
  can(session, "entity.write", { type: "lab_item", business: item.business, ownerIds: { ownerId: item.ownerId, createdBy: item.createdBy } });

export const actorOf = (s: Session): Actor => ({ kind: "user", id: s.userId });

/** Update one card: bumps `version`, writes one audit row of the changed fields. Optional optimistic check. */
export async function writeItem(tx: Tx, item: LabItem, patch: Partial<typeof L.$inferInsert>, actor: Actor, opts: { expectedVersion?: number; audit?: Changes; action?: "update" | "status" } = {}): Promise<LabItem> {
  if (opts.expectedVersion !== undefined && opts.expectedVersion !== item.version) {
    throw new UserError("Карточку уже изменили: обновите страницу, чтобы не затереть чужую правку.", 409);
  }
  const [row] = await tx.update(L).set({ ...patch, updatedAt: new Date(), version: item.version + 1 }).where(and(eq(L.id, item.id), eq(L.version, item.version))).returning();
  if (!row) throw new UserError("Карточку только что изменили: обновите страницу и повторите.", 409);
  await mutate(tx, { entityType: "lab_item", entityId: item.id, action: opts.action ?? "update", actor, changes: opts.audit ?? {} });
  return row;
}

// ------------------------------------------------------------------ events

export type LabEvents = {
  "lab.idea.created": { itemId: string; source: string };
  "lab.experiment.accepted": { itemId: string };
  "lab.experiment.started": { itemId: string };
  "lab.experiment.finished": { itemId: string; early: boolean };
  "lab.report.accepted": { itemId: string };
  "lab.experiment.closed": { itemId: string; decision: string };
};
/** Lab events are not in `DomainEvents` of mutate.ts yet (requests-w3.md): written exactly like `emit()` does. */
export async function emitLab<N extends keyof LabEvents>(tx: Tx, name: N, item: Pick<LabItem, "id" | "business">, data: LabEvents[N], actor: Actor, dedupeKey?: string): Promise<void> {
  await tx.insert(schema.domainEvents).values({
    name, v: 1, entityType: "lab_item", entityId: item.id, business: item.business, actorKind: actor.kind, actorId: actor.id ?? null,
    payload: data as Record<string, unknown>, dedupeKey: dedupeKey ?? `${name}:${item.id}:${Date.now()}`,
  }).onConflictDoNothing();
}

// ------------------------------------------------------------------ people

/** Who gets the steps of a card: its owner, else the first owner of the system. */
export async function stepAssignee(item: Pick<LabItem, "ownerId" | "createdBy">): Promise<string | null> {
  if (item.ownerId) return item.ownerId;
  const [u] = await db().select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.role, "owner"), eq(schema.users.active, true))).orderBy(schema.users.createdAt).limit(1);
  return u?.id ?? item.createdBy ?? null;
}

/** A person for a job word («Маркетолог» → job code) or null: the owner of the card gets it then. */
export async function userByJob(job: string | undefined | null, business: Business | null): Promise<string | null> {
  if (!job) return null;
  const rows = await db().select({ id: schema.users.id, businesses: schema.users.businesses }).from(schema.users)
    .where(and(eq(schema.users.active, true), sql`${schema.users.job} = ${job}`)).orderBy(desc(schema.users.createdAt));
  const hit = rows.find((u) => !business || (u.businesses as string[]).includes(business)) ?? rows[0];
  return hit?.id ?? null;
}

export { labCode };
