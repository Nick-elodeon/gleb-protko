/**
 * Смета №433 end to end on a real database (owner 15.12): the supplier catalog imported from the (trimmed) 14.12 crawl, the
 * description «Жалюзи плиссе, ткань simple charcoal» with the model's wrong answer (a curtain «simple charcoal» + a blind) →
 * per window ONE ZALUZI.LV pleated blind line priced through the supplier price (mocked: no supplier is ever called), the colour
 * and system questions; the system chip re-prices on the server; «Подобрать строки» keeps the line; a role without the cost right
 * never sees the purchase.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";
import FIX from "./fixtures/suppliers/blinds-catalog.json";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }), headers: async () => new Headers() }));
const box: { s: unknown } = { s: null };
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), requireSession: async () => {
  const a = await orig<typeof import("@/lib/auth")>();
  if (!box.s) throw new a.HttpError(401, "Нужно войти");
  return box.s;
} }));
const ai: { next: unknown } = { next: null };
vi.mock("@/lib/ai/run-agent", async (orig) => ({ ...(await orig<typeof import("@/lib/ai/run-agent")>()), runAgent: vi.fn(async () => ai.next ?? { mode: "manual", runId: "r0", reason: "no_credit", reasonText: "x" }) }));
/** The supplier's price, mocked: PV1 41.18 €, PV2 61.78 €; every call recorded (the colour must be in it). */
const asked: { key: string; choices: Record<string, string>; w: number; h: number }[] = [];
vi.mock("@/lib/suppliers/price", async (orig) => ({ ...(await orig<typeof import("@/lib/suppliers/price")>()), price: vi.fn(async (_s: string, key: string, choices: Record<string, string>, w: number, h: number) => {
  asked.push({ key, choices, w, h });
  return { purchase: key === "16-34-62-0" ? 6178 : 4118, list: null, allowed: true, source: "snapshot", at: "2026-12-14T12:00:00.000Z", note: "noanswer", choices };
}) }));

const sess = (role: string) => ({ userId: "00000000-0000-4000-8000-000000000001", role, name: "T", job: "manager", businesses: ["homestory"], flags: { finance: role === "owner", health: false, export: false, approve: false }, approveLimitCents: null, features: {} });
const req = (url: string, method = "GET", body?: unknown) => new Request(`http://x${url}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

let list: typeof import("@/app/api/estimates/route");
let one: typeof import("@/app/api/estimates/[id]/route");

const T433 = "Жалюзи плиссе, ткань simple charcoal. Уточнить комнату и тип ткани.\n0.708×1.828\n0.81×1.93";
const AI433 = {
  clientName: "", clientPhone: "", clientAddress: "", place: "", delivery: null, montage: null, discountPercent: null, notes: "",
  positions: [[0.708, 1.828], [0.81, 1.93]].map(([w, h]) => ({
    room: "", productType: "curtains", windows: 1, widthM: w, heightM: h, corniceM: null, cornice: true, note: "", toCheck: [], romanTape: null,
    blocks: [{ kind: "curtain", fabric: "simple charcoal", fold: null, priceEur: null, rollWidthM: null }],
    extras: [{ name: "Жалюзи плиссе", variant: "", qty: 1, priceEur: null }],
  })),
};

beforeAll(async () => {
  await resetDb();
  list = await import("@/app/api/estimates/route");
  one = await import("@/app/api/estimates/[id]/route");
  await (await import("@/lib/estimates/service")).ensureCatalogSeeded(true);
  const rep = await (await import("@/lib/suppliers/import")).importSnapshot(FIX as unknown as Record<string, unknown>);
  expect(rep.find((r) => r.supplier === "zaluzi")?.products).toBeGreaterThan(5);
});

type Est = { id: string; rev: number; doc: { positions: { id: string; blocks: unknown[]; extras: { name: string; variant: string; price: number; cost: number | null; supplier?: { product: string; purchase: number | null; choices: Record<string, string>; source: string; fx: unknown } | null }[]; montage: { kind: string; price: number | null }; smart: { assumptions: { key: string; item?: number; text: string; options?: { value: string; label: string }[] }[] } | null }[] } };

describe("смета №433 on the database", () => {
  let e: Est;
  it("the model's answer (curtain + blind) → per window one priced ZALUZI.LV pleated blind, questions about fabric and system only", async () => {
    box.s = sess("owner");
    ai.next = { mode: "ai", runId: "r433", output: AI433 };
    const res = await list.POST(req("/api/estimates", "POST", { text: T433 }));
    expect(res.status).toBe(201);
    e = (await res.json()).estimate;
    expect(asked.map((a) => [a.key, a.w, a.h, Object.values(a.choices).includes("1568")])).toEqual([["16-34-61-0", 0.708, 1.828, true], ["16-34-61-0", 0.81, 1.93, true]]);
    expect(e.doc.positions.length).toBe(2);
    for (const p of e.doc.positions) {
      expect(p.blocks).toEqual([]);
      expect(p.extras.map((x) => [x.name, x.variant, x.price, x.supplier?.product, x.supplier?.source])).toEqual([["Plisētas žalūzijas", "Vegas · PV1, SIMPLE 162 charcoal", 9966, "16-34-61-0", "snapshot"]]);
      expect(p.montage).toMatchObject({ kind: "blinds", price: 3000 });
      const keys = p.smart!.assumptions.map((a) => a.key);
      expect(keys).toEqual(expect.arrayContaining(["blind_colour", "blind_system"]));
      for (const k of ["ratio", "panels", "cut", "brackets", "montage_curtains"]) expect(keys).not.toContain(k);
    }
  });

  it("the system chip «Vegas PV2» re-prices that window on the server; «Подобрать строки» keeps it", async () => {
    const p = e.doc.positions[0];
    const sys = p.smart!.assumptions.find((a) => a.key === "blind_system")!;
    const pv2 = sys.options!.find((o) => o.value === "zaluzi:16-34-62-0")!;
    expect(pv2.label).toBe("ZALUZI.LV Vegas · PV2");
    asked.length = 0;
    const r = await (await one.POST(req(`/api/estimates/${e.id}`, "POST", { action: "suggest", rev: e.rev, positionId: p.id, choice: { key: "blind_system", item: sys.item, value: pv2.value } }), ctx(e.id))).json();
    expect(asked.map((a) => a.key)).toEqual(["16-34-62-0"]);
    e = r.estimate;
    expect(e.doc.positions[0].extras.map((x) => [x.supplier?.product, x.price])).toEqual([["16-34-62-0", 14951]]);
    asked.length = 0;
    const r2 = await (await one.POST(req(`/api/estimates/${e.id}`, "POST", { action: "suggest", rev: e.rev, positionId: e.doc.positions[0].id }), ctx(e.id))).json();
    expect(asked).toEqual([]);
    e = r2.estimate;
    expect(e.doc.positions[0].extras.map((x) => [x.supplier?.product, x.price])).toEqual([["16-34-62-0", 14951]]);
    expect(e.doc.positions[1].extras.map((x) => [x.supplier?.product, x.price])).toEqual([["16-34-61-0", 9966]]);
  });

  it("the window width typed in the editor re-prices the supplier blind for the new size («Подобрать строки», resize) (смета №437)", async () => {
    const doc = structuredClone(e.doc) as unknown as { positions: { width: number }[] };
    doc.positions[1].width = 1.62;
    const patched = await (await one.PATCH(req(`/api/estimates/${e.id}`, "PATCH", { doc, rev: e.rev }), ctx(e.id))).json();
    e = patched.estimate;
    asked.length = 0;
    const r = await (await one.POST(req(`/api/estimates/${e.id}`, "POST", { action: "suggest", rev: e.rev, positionId: e.doc.positions[1].id, resize: true }), ctx(e.id))).json();
    expect(asked.map((a) => [a.key, a.w, a.h])).toEqual([["16-34-61-0", 1.62, 1.93]]);
    e = r.estimate;
    expect(e.doc.positions[1].extras[0].supplier).toMatchObject({ product: "16-34-61-0", w: 1.62, h: 1.93 });
    expect((e.doc.positions[1] as unknown as { smart: { input: { openings: { width: number }[] } } }).smart.input.openings[0].width).toBe(1.62);
    expect(e.doc.positions[0].extras[0].supplier).toMatchObject({ w: 0.708 });
  });

  it("the simple parser (no model) gives the same lines", async () => {
    ai.next = null;
    asked.length = 0;
    const j = await (await list.POST(req("/api/estimates", "POST", { text: T433 }))).json();
    expect(j.parse.mode).toBe("simple");
    expect(j.estimate.doc.positions.map((p: Est["doc"]["positions"][number]) => p.extras.map((x) => [x.supplier?.product, x.price]))).toEqual([[["16-34-61-0", 9966]], [["16-34-61-0", 9966]]]);
  });

  it("a role without the cost right (a reader, not an estimator) never sees the purchase", async () => {
    box.s = sess("viewer");
    const j = await (await one.GET(req(`/api/estimates/${e.id}`), ctx(e.id))).json();
    const x = j.estimate.doc.positions[0].extras[0];
    expect(x.price).toBe(14951);
    expect(x.cost ?? null).toBeNull();
    expect(x.supplier.purchase ?? null).toBeNull();
  });
});
