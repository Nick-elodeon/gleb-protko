/** M3-10 alerts of the action journal: a broken hash chain (somebody edited the journal) goes to the owner, critical type 6. */
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { ChainCheck } from "./journal";

export async function alertChainBroken(r: ChainCheck, now = new Date()): Promise<void> {
  const owners = await db().select().from(schema.users).where(and(eq(schema.users.active, true), eq(schema.users.role, "owner")));
  const { sendMarketing } = await import("@/lib/marketing/notify/send");
  await sendMarketing({
    kind: "mkt_connection", title: "Журнал изменений рекламы повреждён",
    body: `Проверка целостности: запись №${r.brokenAt?.seq ?? "?"} изменена или удалена вне панели (${r.brokenAt?.why === "link" ? "разрыв цепочки" : r.brokenAt?.why === "tail" ? "удалены последние записи" : "подмена содержимого"}). Проверьте доступы к базе.`,
    actions: [{ key: "open", label: "Открыть в панели" }], href: "/marketing/assistant?v=log",
    business: null, to: owners, dedupeKey: `mkt:chain:${r.brokenAt?.id ?? "x"}`, now,
  });
}
