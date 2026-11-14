import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { getScope, scopeBiz } from "@/lib/scope";
import { search } from "@/lib/crm/service";
import { ymd, dm } from "@/lib/time";

export const GET = route(async (req: Request) => {
  await requireSession("viewer");
  const q = new URL(req.url).searchParams.get("q") ?? "";
  const r = await search(q, scopeBiz(await getScope()));
  const hits = [
    ...r.contacts.map((c) => ({ kind: "Клиент", href: `/crm/contacts/${c.id}`, title: c.name, sub: c.phone ?? (c.igUsername ? `@${c.igUsername}` : ""), biz: c.businesses.length === 1 ? c.businesses[0] : undefined })),
    ...r.deals.map((d) => ({ kind: "Сделка", href: `/crm/deals/${d.id}`, title: d.title, biz: d.business })),
    ...r.orders.map((o) => ({ kind: "Заказ", href: `/orders/${o.id}`, title: `Заказ №${o.number}`, sub: o.address, biz: "homestory" as const })),
    ...r.tasks.map((t) => ({
      kind: "Задача", href: `/tasks?task=${t.id}${t.draft && !t.done ? "&tab=outbox" : ""}`, title: t.title,
      sub: t.done ? "выполнена" : t.dueAt ? `срок ${dm(t.dueAt, true)}` : "без срока", biz: t.business ?? undefined,
    })),
    ...r.bookings.map((b) => ({ kind: "Запись", href: `/bookings?d=${ymd(b.startsAt)}`, title: b.name ? `${b.name}: ${b.serviceTitle}` : b.serviceTitle || "Запись", sub: dm(b.startsAt, true), biz: "polar" as const })),
  ];
  return json({ hits });
});
