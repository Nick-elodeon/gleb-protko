/** Данные страницы статуса заказа `/o/<token>`: минимум C2 — первое имя, номер, этапы, фото «для клиента». */
import { eq } from "drizzle-orm";
import { db, schema } from "../db";
import { getSetting } from "../settings";
import { buildTimeline, type Timeline } from "./timeline";
import { listClientPhotos, type ClientPhoto } from "./photos";
import { ORDER_KIND_LABEL } from "../crm/constants";

export type PublicOrderView = {
  id: string; number: number; kind: "cleaning" | "sewing"; kindLabel: string; firstName: string; managerName: string;
  timeline: Timeline; photos: ClientPhoto[]; company: Awaited<ReturnType<typeof getSetting<"homestory.company">>>;
};

export async function loadPublicOrder(orderId: string): Promise<PublicOrderView | null> {
  const [row] = await db().select({ o: schema.orders, name: schema.contacts.name }).from(schema.orders)
    .innerJoin(schema.contacts, eq(schema.contacts.id, schema.orders.contactId)).where(eq(schema.orders.id, orderId));
  if (!row) return null;
  const o = row.o;
  let managerName = "";
  if (o.assigneeId) {
    const [u] = await db().select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, o.assigneeId));
    managerName = (u?.name ?? "").trim().split(/\s+/)[0] ?? "";
  }
  const [photos, company] = await Promise.all([listClientPhotos(o.id), getSetting("homestory.company")]);
  return {
    id: o.id, number: o.number, kind: o.kind, kindLabel: ORDER_KIND_LABEL[o.kind], firstName: (row.name ?? "").trim().split(/\s+/)[0] ?? "",
    managerName, timeline: buildTimeline(o), photos, company,
  };
}
