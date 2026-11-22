/** Экраны переноса: доска и список перенесённой воронки, карточка сделки из Bitrix (поля, компания, товары, история), страница переноса. */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { useTestEnv, resetDb } from "./setup-db";
import * as F from "./fixtures/bitrix/portal";
useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: vi.fn(), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams(), notFound: () => { throw new Error("404"); }, redirect: () => { throw new Error("redirect"); } }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }), headers: async () => new Headers() }));
vi.mock("@/lib/scope", async (o) => ({ ...(await o<typeof import("@/lib/scope")>()), getScope: async () => "homestory" }));
let uid = "";
vi.mock("@/lib/auth", async (o) => ({ ...(await o<typeof import("@/lib/auth")>()), getSession: async () => ({ userId: uid, role: "owner", name: "G", businesses: ["polar", "homestory"], flags: { finance: true, health: true, export: true, approve: true } }) }));
describe("экраны переноса из Bitrix", () => {
  beforeAll(async () => {
    await resetDb();
    const { db, schema } = await import("@/lib/db");
    const [o] = await db().insert(schema.users).values({ email: "owner@homestory.test", name: "G", passwordHash: "x", role: "owner", job: "owner" }).returning(); uid = o.id;
    const imp = await import("@/lib/import/bitrix/importer");
    for (const [k, items] of F.ORDER) await imp.importBitrixBatch(k as never, structuredClone(items) as never);
  });
  it("доска, список, карточка и страница переноса рисуются; чувствительного и кодов UF на экране нет", async () => {
    const { default: Deals } = await import("@/app/(app)/crm/deals/page");
    for (const sp of [{ p: "bx0" }, { p: "bx2" }, { p: "leads" }, { p: "hs_sewing" }, { p: "bx0", view: "list" }, { p: "bx0", view: "list", s: "EXECUTING" }]) {
      const html = renderToStaticMarkup(await Deals({ searchParams: Promise.resolve(sp) }));
      expect(html.length).toBeGreaterThan(100);
      if (sp.p === "bx0" && !sp.view) { expect(html).toContain("Замеры"); expect(html).toContain("Шторы на заказ"); expect(html).toContain("Заявки"); }
      if (sp.view === "list") expect(html).toContain("Шторы в гостиную, Elizabetes 10");
    }
    const { db, schema } = await import("@/lib/db");
    const { eq } = await import("drizzle-orm");
    const [d] = await db().select().from(schema.deals).where(eq(schema.deals.externalId, "deal:101"));
    const { default: Deal } = await import("@/app/(app)/crm/deals/[id]/page");
    const html = renderToStaticMarkup(await Deal({ params: Promise.resolve({ id: d.id }), searchParams: Promise.resolve({}) }));
    for (const want of ["из Bitrix №101", "Поля из Bitrix", "Количество окон", "Блэкаут", "Хранится зашифрованно", "Все поля из Bitrix", "SIA Dizains", "LV40003000001",
      "Ткань блэкаут", "Итого", "Письмо клиенту: Расчёт штор", "Заявка №55 из Bitrix", "Монтаж в гостиной", "Рекомендация дизайнера Ильзе"]) expect(html, want).toContain(want);
    const text = html.replace(/<[^>]+>/g, " ");
    for (const never of [F.PCODE, F.IBAN]) expect(html, never).not.toContain(never);
    for (const never of ["UF_CRM", "MODIFY_BY_ID"]) expect(text, never).not.toContain(never);
    const { default: Imp } = await import("@/app/(app)/settings/import/bitrix/page");
    renderToStaticMarkup(await Imp());
  });
});
