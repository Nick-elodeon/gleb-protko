/**
 * `#` suggestions in the composer: tasks, orders (№), deals, clients the user can read. Small, deterministic.
 */
import { and, desc, ilike, or, eq, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Session } from "../auth";
import { canOnEntity, entityRef, loadEntity } from "../entities";
import { scopeQuery } from "../auth/can";

export type RefHit = { type: string; id: string; label: string; title: string; href: string };

export async function searchRefs(session: Session, q: string, limit = 8): Promise<RefHit[]> {
  const needle = q.trim().replace(/^#/, "");
  const like = `%${needle.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
  const num = /^\d{1,7}$/.test(needle) ? Number(needle) : null;
  const T = schema.tasks, O = schema.orders, D = schema.deals, C = schema.contacts;
  const [tasks, orders, deals, contacts] = await Promise.all([
    db().select({ id: T.id }).from(T).where(and(needle ? ilike(T.title, like) : undefined, scopeQuery(session, "task"))).orderBy(desc(T.createdAt)).limit(4),
    session.businesses.includes("homestory")
      ? db().select({ id: O.id }).from(O).where(and(num != null ? eq(O.number, num) : needle ? ilike(O.address, like) : undefined, scopeQuery(session, "order"))).orderBy(desc(O.createdAt)).limit(4)
      : [],
    session.role === "staff" ? [] : db().select({ id: D.id }).from(D).where(needle ? ilike(D.title, like) : undefined).orderBy(desc(D.createdAt)).limit(3),
    session.role === "staff" || !needle ? [] : db().select({ id: C.id }).from(C).where(or(ilike(C.name, like), ilike(sql`coalesce(${C.phone}, '')`, like))).orderBy(desc(C.createdAt)).limit(3),
  ]);
  const out: RefHit[] = [];
  const add = async (type: string, id: string) => {
    const ref = await entityRef(type, id);
    if (!ref) return;
    const row = await loadEntity(type, id);
    if (row && canOnEntity(session, "entity.read", type, row)) out.push({ type, id, label: ref.label, title: ref.title, href: ref.href });
  };
  for (const r of orders) await add("order", r.id);
  for (const r of tasks) await add("task", r.id);
  for (const r of deals) await add("deal", r.id);
  for (const r of contacts) await add("contact", r.id);
  return out.slice(0, limit);
}

/** «К чему?» for the master's camera slot: my open tasks (by due date) and my active orders. */
export async function cameraTargets(session: Session): Promise<RefHit[]> {
  const T = schema.tasks, O = schema.orders;
  const [tasks, orders] = await Promise.all([
    db().select({ id: T.id }).from(T).where(and(eq(T.assigneeId, session.userId), sql`${T.status} not in ('done','cancelled')`))
      .orderBy(sql`${T.dueAt} asc nulls last`, desc(T.createdAt)).limit(8),
    session.businesses.includes("homestory")
      ? db().select({ id: O.id }).from(O).where(and(sql`${O.stage} not in ('done','cancelled')`, scopeQuery(session, "order"))).orderBy(desc(O.createdAt)).limit(8)
      : [],
  ]);
  const out: RefHit[] = [];
  for (const [type, list] of [["order", orders], ["task", tasks]] as const) {
    for (const r of list) {
      const ref = await entityRef(type, r.id);
      const row = ref && (await loadEntity(type, r.id));
      if (ref && row && canOnEntity(session, "entity.read", type, row)) out.push({ type, id: r.id, label: ref.label, title: ref.title, href: ref.href });
    }
  }
  return out;
}
