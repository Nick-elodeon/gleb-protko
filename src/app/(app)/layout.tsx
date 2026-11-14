import { redirect } from "next/navigation";
import { and, eq, inArray, lt, sql, gt } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { getScope, scopeBiz } from "@/lib/scope";
import { Sidebar, MobileNav, TopBar, type Counts } from "@/components/nav";

export const dynamic = "force-dynamic";

async function counts(biz: ("polar" | "homestory")[]): Promise<Counts> {
  const n = sql<number>`count(*)::int`;
  const [[inbox], [tasks], [overdue], [approvals], [orders]] = await Promise.all([
    db().select({ n }).from(schema.conversations).where(and(inArray(schema.conversations.business, biz), gt(schema.conversations.unread, 0), eq(schema.conversations.status, "open"))),
    db().select({ n }).from(schema.tasks).where(and(eq(schema.tasks.done, false), sql`(${schema.tasks.business} is null or ${schema.tasks.business} in ${biz})`)),
    db().select({ n }).from(schema.tasks).where(and(eq(schema.tasks.done, false), lt(schema.tasks.dueAt, new Date()), sql`(${schema.tasks.business} is null or ${schema.tasks.business} in ${biz})`)),
    db().select({ n }).from(schema.posts).where(and(inArray(schema.posts.status, ["pending_approval", "ready"]), inArray(schema.posts.business, biz))),
    biz.includes("homestory") ? db().select({ n }).from(schema.orders).where(eq(schema.orders.stage, "new")) : Promise.resolve([{ n: 0 }]),
  ]);
  return { inbox: inbox.n, tasks: tasks.n, overdue: overdue.n, approvals: approvals.n, orders: orders.n };
}

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  if (!session) redirect("/login");
  const scope = await getScope();
  const c = await counts(scopeBiz(scope));
  return (
    <div data-biz={scope} className="flex min-h-screen">
      <Sidebar scope={scope} counts={c} user={session.name || "Выйти"} />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar scope={scope} />
        <main className="min-w-0 flex-1 px-4 pb-24 pt-6 md:px-8 lg:pb-10">{children}</main>
      </div>
      <MobileNav counts={c} />
    </div>
  );
}
