/** Server side of quick add: the parser with the real team, and `#…` references resolved to a contact or an order. */
import { and, eq, ilike } from "drizzle-orm";
import { scopeQuery } from "@/lib/auth/can";
import { db, schema } from "@/lib/db";
import type { Session } from "@/lib/auth";
import { parseQuickAdd, type ChipKind, type QuickAddResult } from "@/lib/quickadd";
import { teamUsers } from "@/app/api/tasks/_lib";

export type ResolvedRef = { raw: string; type: "contact" | "order" | null; id: string | null; label: string };
export type ResolvedQuick = QuickAddResult & { contactId?: string; orderId?: string; resolved: ResolvedRef[] };

export async function resolveQuick(text: string, s: Session, opts: { skip?: ChipKind[]; now?: Date } = {}): Promise<ResolvedQuick> {
  const users = await teamUsers();
  const r = parseQuickAdd(text, { users, now: opts.now }, { skip: opts.skip });
  const out: ResolvedQuick = { ...r, resolved: [] };
  for (const ref of r.refs) {
    if (ref.kind === "number") {
      const [o] = s.businesses.includes("homestory")
        ? await db().select({ id: schema.orders.id, contactId: schema.orders.contactId }).from(schema.orders).where(and(eq(schema.orders.number, ref.value), scopeQuery(s, "order"))) : [];
      if (o) {
        out.orderId ??= o.id; out.contactId ??= o.contactId ?? undefined; out.business ??= "homestory";
        out.resolved.push({ raw: ref.raw, type: "order", id: o.id, label: `Заказ №${ref.value}` });
      } else out.resolved.push({ raw: ref.raw, type: null, id: null, label: `${ref.raw} — не найден` });
    } else if (s.role === "staff") {
      // Staff do not read the client base: a `#Name` is not looked up (no client names leak through quick add).
      out.resolved.push({ raw: ref.raw, type: null, id: null, label: `${ref.raw} — не найден` });
    } else {
      const q = ref.value.replace(/[%_]/g, "\\$&");
      const c = schema.contacts;
      const rows = await db().select({ id: c.id, name: c.name }).from(c)
        .where(ilike(c.name, `%${q}%`)).limit(2);
      // Names in Russian are declined («Беловой» → «Белова»): retry with the stem.
      const stem = q.length > 4 ? q.replace(/(ой|ей|ою|ому|ым|ой|у|е|ы|а|я)$/u, "") : q;
      const hits = rows.length ? rows : stem !== q ? await db().select({ id: c.id, name: c.name }).from(c).where(ilike(c.name, `%${stem}%`)).limit(2) : [];
      if (hits.length >= 1) {
        out.contactId ??= hits[0].id;
        out.resolved.push({ raw: ref.raw, type: "contact", id: hits[0].id, label: hits[0].name + (hits.length > 1 ? " (есть ещё)" : "") });
      } else out.resolved.push({ raw: ref.raw, type: null, id: null, label: `${ref.raw} — не найден` });
    }
  }
  // An unresolved reference stays in the title (a parse problem never loses text).
  const lost = out.resolved.filter((x) => !x.id).map((x) => x.raw);
  if (lost.length) out.title = [out.title, ...lost].filter(Boolean).join(" ");
  return out;
}
