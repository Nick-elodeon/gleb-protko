/** Wave 1 integrator: migration 0005 columns, deal owner, order task via the 1A service, measurement event, shared schema. */
import { describe, it, expect, beforeAll } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
let dbm: typeof import("@/lib/db");
const D = () => dbm.db();
const S = () => dbm.schema;

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
});

describe("0005_wave1", () => {
  it("adds contacts.profile, contacts.birthday and tasks.archived_at", async () => {
    const rows = (await D().execute(sql`select table_name, column_name from information_schema.columns
      where (table_name = 'contacts' and column_name in ('profile','birthday')) or (table_name = 'tasks' and column_name = 'archived_at')`)) as unknown as { column_name: string }[];
    expect(rows.map((r) => r.column_name).sort()).toEqual(["archived_at", "birthday", "profile"]);
    const [c] = await D().insert(S().contacts).values({ name: "Профиль" }).returning();
    expect(c.profile).toEqual({});
  });
});

describe("integrator tails", () => {
  it("OrderItemSchema keeps pleat and note", async () => {
    const { OrderItemSchema } = await import("@/lib/homestory-schemas");
    const r = OrderItemSchema.parse({ room: "Гостиная", windows: 2, kind: "Римская", pleat: "волна", note: "подшить" });
    expect(r).toMatchObject({ pleat: "волна", note: "подшить" });
  });

  it("deal owner can be changed; an inactive user is refused", async () => {
    const svc = await import("@/lib/crm/service");
    const [c] = await D().insert(S().contacts).values({ name: "Клиент" }).returning();
    const [a] = await D().insert(S().users).values({ email: "own-a@test.local", name: "Анна", passwordHash: "x" }).returning();
    const [b] = await D().insert(S().users).values({ email: "own-b@test.local", name: "Борис", passwordHash: "x", active: false }).returning();
    const [deal] = await D().insert(S().deals).values({ contactId: c.id, business: "homestory", title: "Шторы", stage: "homestory:new" }).returning();
    const d = await svc.updateDeal(deal.id, { ownerId: a.id }, "test");
    expect(d.ownerId).toBe(a.id);
    await expect(svc.updateDeal(deal.id, { ownerId: b.id }, "test")).rejects.toThrow(/деактивирован/);
    expect((await svc.updateDeal(deal.id, { ownerId: null }, "test")).ownerId).toBeNull();
  });

  it("order.measurement_recorded is in the event catalog and can be emitted", async () => {
    const mut = await import("@/lib/mutate");
    const id = await mut.withTx((tx) => mut.emit(tx, "order.measurement_recorded", { data: { orderId: "00000000-0000-0000-0000-000000000001", items: 3 } }));
    expect(id).toBeTruthy();
    const [ev] = await D().select().from(S().domainEvents).where(eq(S().domainEvents.id, id!));
    expect(ev.name).toBe("order.measurement_recorded");
  });

  it("task entity href is /tasks/<number>", async () => {
    const ent = await import("@/lib/entities");
    const [t] = await D().insert(S().tasks).values({ title: "Ссылка" }).returning();
    expect((await ent.entityRef("task", t.id))!.href).toBe(`/tasks/${t.number}`);
  });
});
