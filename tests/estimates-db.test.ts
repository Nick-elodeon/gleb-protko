/**
 * «Расчёт смет» end to end on a real database: create from a description (AI answer mocked, and the no-AI path), autosave with
 * the revision lock, duplicate, link to an order, estimate → КП, PDF route, list search, rights (staff, Polar-only), bot intent.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }), headers: async () => new Headers() }));
const box: { s: unknown } = { s: null };
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), requireSession: async (min?: string) => {
  const a = await orig<typeof import("@/lib/auth")>();
  const s = box.s as { role: string } | null;
  if (!s) throw new a.HttpError(401, "Нужно войти");
  const rank: Record<string, number> = { viewer: 0, staff: 1, manager: 2, editor: 2, owner: 3 };
  if (rank[s.role] < rank[min ?? "viewer"]) throw new a.HttpError(403, "Недостаточно прав");
  return s;
} }));
const ai: { next: unknown } = { next: null };
vi.mock("@/lib/ai/run-agent", async (orig) => ({ ...(await orig<typeof import("@/lib/ai/run-agent")>()), runAgent: vi.fn(async () => ai.next ?? { mode: "manual", runId: "r0", reason: "no_credit", reasonText: "x" }) }));

const sess = (role: string, businesses: string[] = ["homestory", "polar"], userId = "00000000-0000-4000-8000-000000000001") =>
  ({ userId, role, name: "T", job: role === "staff" ? "master" : "manager", businesses, flags: { finance: role === "owner", health: false, export: false, approve: false }, approveLimitCents: null, features: {} });
const req = (url: string, method = "GET", body?: unknown) => new Request(`http://x${url}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

let list: typeof import("@/app/api/estimates/route");
let one: typeof import("@/app/api/estimates/[id]/route");
let pdf: typeof import("@/app/api/estimates/[id]/pdf/route");
let dbm: typeof import("@/lib/db");
let cat: typeof import("@/app/api/estimates/catalog/route");

beforeAll(async () => {
  await resetDb();
  dbm = await import("@/lib/db");
  list = await import("@/app/api/estimates/route");
  one = await import("@/app/api/estimates/[id]/route");
  pdf = await import("@/app/api/estimates/[id]/pdf/route");
  cat = await import("@/app/api/estimates/catalog/route");
  await (await import("@/lib/estimates/service")).ensureCatalogSeeded(true);
});

const TEXT = "кухня, окно 2.40×2.60, тюль Yildiz 102, плотные Blek 24 на ленте 1:2, карниз 2.6, монтаж, доставка Юрмала";

describe("estimates API", () => {
  it("creates from a description with the AI answer: positions, catalog prices, rails, delivery zone; numbering continues the sheets", async () => {
    box.s = sess("owner");
    ai.next = { mode: "ai", runId: "r1", output: {
      clientName: "Jānis", clientPhone: "", clientAddress: "", place: "Юрмала", delivery: true, montage: true, discountPercent: null, notes: "",
      positions: [{ room: "Virtuve", productType: "curtains", windows: 1, widthM: 2.4, heightM: 2.6, corniceM: 2.6, cornice: true, note: "", toCheck: [], extras: [],
        blocks: [{ kind: "tulle", fabric: "Yildiz 102", fold: null }, { kind: "blackout", fabric: "Blek 24", fold: 2 }] }],
    } };
    const res = await list.POST(req("/api/estimates", "POST", { text: TEXT }));
    expect(res.status).toBe(201);
    const j = await res.json();
    expect(j.parse.mode).toBe("ai");
    const e = j.estimate;
    expect(e.number).toBe(425);
    expect(e.doc.client.name).toBe("Jānis");
    expect(e.doc.delivery).toMatchObject({ zone: "near", place: "Jūrmala", mode: "company" });
    // the smart fill: rails for 2 rows of the 2.6 m cornice, brackets, every line with «why», assumptions as chips
    const p0 = e.doc.positions[0];
    expect(p0).toMatchObject({ room: "Virtuve", productType: "Aizkari", width: 2.4, height: 2.6, cornice: 2.6 });
    expect(p0.extras[0]).toMatchObject({ name: "Sliedes", variant: "KS, balts", qty: 5.2, price: 2000, rail: true });
    expect(p0.blocks[0].lines.fabric).toMatchObject({ name: "Yildiz 102", qty: 5, price: 1600 });
    expect(p0.blocks[0].lines.fabric.why).toMatch(/0\.18/);
    expect(p0.montage).toMatchObject({ kind: "curtain", price: 8320 });
    expect(p0.smart.assumptions.some((a: { key: string; options?: unknown[] }) => a.key === "panels" && a.options?.length)).toBe(true);
    const { calcEstimate } = await import("@/lib/estimates/calc");
    const { calcContext } = await import("@/lib/estimates/service");
    const { rules, catalog } = await calcContext();
    const r = calcEstimate(e.doc, rules, catalog);
    expect(r.positions[0].blocks[1].lines[0].price).toBe(5200);
    expect(r.delivery).toBe(3000);
    expect(e.totalCents).toBe(r.totalWithDiscount);
  });

  it("without AI (no money): the simple parser fills, the reason does not name the engine", async () => {
    ai.next = null;
    const j = await (await list.POST(req("/api/estimates", "POST", { text: TEXT }))).json();
    expect(j.parse.mode).toBe("simple");
    expect(j.parse.reasonText).not.toMatch(/claude|anthropic|gemini/i);
    expect(j.estimate.doc.positions[0]).toMatchObject({ room: "Virtuve", width: 2.4, height: 2.6, cornice: 2.6 });
    expect(j.estimate.doc.positions[0].smart).not.toBeNull();
    expect(j.estimate.number).toBe(426);
  });

  it("autosave with the revision lock, duplicate, search, status filter", async () => {
    const e = (await (await list.POST(req("/api/estimates", "POST", {}))).json()).estimate;
    expect(e.doc.positions).toHaveLength(1);
    const doc = { ...e.doc, client: { ...e.doc.client, name: "Ilze Ozola", phone: "29111222" }, discount: 10 };
    const ok = await one.PATCH(req(`/api/estimates/${e.id}`, "PATCH", { doc, rev: e.rev }), ctx(e.id));
    expect(ok.status).toBe(200);
    const saved = (await ok.json()).estimate;
    expect(saved.rev).toBe(e.rev + 1);
    const stale = await one.PATCH(req(`/api/estimates/${e.id}`, "PATCH", { doc, rev: e.rev }), ctx(e.id));
    expect(stale.status).toBe(409);
    expect((await stale.json()).estimate.rev).toBe(saved.rev);
    const dup = await one.POST(req(`/api/estimates/${e.id}`, "POST", { action: "duplicate" }), ctx(e.id));
    expect(dup.status).toBe(201);
    expect((await dup.json()).estimate.doc.client.name).toBe("Ilze Ozola");
    const found = (await (await list.GET(req("/api/estimates?q=ozola"))).json()).estimates;
    expect(found).toHaveLength(2);
    await one.POST(req(`/api/estimates/${e.id}`, "POST", { action: "status", status: "archived" }), ctx(e.id));
    expect((await (await list.GET(req("/api/estimates?q=ozola"))).json()).estimates).toHaveLength(1);
    expect((await (await list.GET(req("/api/estimates?q=29111222&status=all"))).json()).estimates).toHaveLength(2);
  });

  it("fill an empty sheet from text: the untouched blank position is replaced, a second fill appends", async () => {
    ai.next = null;
    const e = (await (await list.POST(req("/api/estimates", "POST", {}))).json()).estimate;
    const r1 = await (await one.POST(req(`/api/estimates/${e.id}`, "POST", { action: "parse", text: TEXT, mode: "append", rev: e.rev }), ctx(e.id))).json();
    expect(r1.estimate.doc.positions).toHaveLength(1);
    expect(r1.estimate.doc.positions[0].width).toBe(2.4);
    const r2 = await (await one.POST(req(`/api/estimates/${e.id}`, "POST", { action: "parse", text: "спальня 1,8 на 2,5 тюль Peri Tull", mode: "append", rev: r1.estimate.rev }), ctx(e.id))).json();
    expect(r2.estimate.doc.positions.map((p: { room: string }) => p.room)).toEqual(["Virtuve", "Guļamistaba"]);
    const stale = await one.POST(req(`/api/estimates/${e.id}`, "POST", { action: "parse", text: "x 1 на 2 тюль", mode: "append", rev: r1.estimate.rev }), ctx(e.id));
    expect(stale.status).toBe(409);
  });

  it("PDF: a real A4 PDF in LV / RU, no internal cost section", async () => {
    const e = (await (await list.GET(req("/api/estimates?q=Jānis"))).json()).estimates[0];
    const res = await pdf.GET(req(`/api/estimates/${e.id}/pdf?lang=ru`), ctx(e.id));
    expect(res.headers.get("content-type")).toBe("application/pdf");
    const buf = Buffer.from(await res.arrayBuffer());
    expect(buf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(buf.length).toBeGreaterThan(20_000);
    expect(buf.toString("latin1")).toContain("/Subtype /Image"); // the logo
  });

  it("link to an order → КП draft with one line per position and delivery", async () => {
    const S = dbm.schema;
    const [c] = await dbm.db().insert(S.contacts).values({ name: "Pēteris", phone: "+37120000000", businesses: ["homestory"] }).returning();
    const [o] = await dbm.db().insert(S.orders).values({ number: 7001, contactId: c.id, kind: "sewing", address: "Mārupe, Liepu 1" }).returning();
    const e = (await (await list.POST(req("/api/estimates", "POST", { text: TEXT }))).json()).estimate;
    const linked = (await (await one.POST(req(`/api/estimates/${e.id}`, "POST", { action: "link_order", orderId: o.id }), ctx(e.id))).json()).estimate;
    expect(linked.orderId).toBe(o.id);
    expect(linked.doc.client.name).toBe("Pēteris");
    expect(linked.doc.orderNo).toBe("7001");
    const q = await (await one.POST(req(`/api/estimates/${e.id}`, "POST", { action: "to_quote" }), ctx(e.id))).json();
    const { getQuote } = await import("@/lib/quote");
    const quote = await getQuote(q.quoteId);
    expect(quote.lines.length).toBe(2);
    expect(quote.lines[1]).toMatchObject({ title: "Transporta pakalpojumi", price: 30 });
  });

  it("price screen edits never change saved estimates; «Обновить цены из прайса» takes them on purpose", async () => {
    box.s = sess("owner");
    ai.next = null;
    const e = (await (await list.POST(req("/api/estimates", "POST", { text: TEXT }))).json()).estimate;
    const svc = await import("@/lib/estimates/service");
    const total0 = (await svc.computeEstimate(e.doc, e)).totalWithDiscount;
    expect(e.doc.positions[0].blocks[0].lines.fabric.price).toBe(1600);
    const { items, rules } = await (await cat.GET()).json();
    const yildiz = items.find((x: { kind: string; name: string }) => x.kind === "fabric" && x.name === "Yildiz");
    const r1 = await cat.POST(req("/api/estimates/catalog", "POST", { op: "update", id: yildiz.id, price: 2000, data: { rollHeight: 3.1 } }));
    expect((await r1.json()).item).toMatchObject({ price: 2000, origin: "manual", data: { rollHeight: 3.1 } });
    // montage per metre is the catalog rate row «montage:rail_m» (the price screen edits it there); rules still save (smart validated)
    const rail = items.find((x: { code: string }) => x.code === "montage:rail_m");
    await cat.POST(req("/api/estimates/catalog", "POST", { op: "update", id: rail.id, price: 2000 }));
    expect((await cat.POST(req("/api/estimates/catalog", "POST", { op: "rules", rules: { ...rules, smart: { families: "bad" } } }))).status).toBe(400);
    expect((await cat.POST(req("/api/estimates/catalog", "POST", { op: "rules", rules }))).status).toBe(200);
    // the saved estimate, re-saved by the editor (which sends the doc back), keeps its prices
    const fresh = (await (await one.GET(req(`/api/estimates/${e.id}`), ctx(e.id))).json()).estimate;
    const re = (await (await one.PATCH(req(`/api/estimates/${e.id}`, "PATCH", { doc: fresh.doc, rev: fresh.rev }), ctx(e.id))).json()).estimate;
    expect((await svc.computeEstimate(re.doc, re)).totalWithDiscount).toBe(total0);
    expect(re.totalCents).toBe(total0);
    // a new estimate uses the new prices
    const e2 = (await (await list.POST(req("/api/estimates", "POST", { text: TEXT }))).json()).estimate;
    expect(e2.totalCents).toBeGreaterThan(total0);
    // refresh: the old one takes the new prices
    const rf = await (await one.POST(req(`/api/estimates/${e.id}`, "POST", { action: "refresh_prices", rev: re.rev }), ctx(e.id))).json();
    expect(rf.changed).toBeGreaterThan(0);
    expect(rf.rules.montage.perMeter).toBe(2000);
    expect(rf.estimate.totalCents).toBe(e2.totalCents);
    // re-seeding keeps the hand-edited row
    await svc.ensureCatalogSeeded(true);
    const again = (await (await cat.GET()).json()).items.find((x: { id: string }) => x.id === yildiz.id);
    expect(again.price).toBe(2000);
    // add and remove a row; a viewer reads but cannot edit; purchase prices hidden without the cost right
    const added = (await (await cat.POST(req("/api/estimates/catalog", "POST", { op: "create", kind: "fabric", name: "Test Velvet", price: 3000, cost: 1200 }))).json()).item;
    expect(added).toMatchObject({ name: "Test Velvet", price: 3000, cost: 1200 });
    expect((await (await cat.POST(req("/api/estimates/catalog", "POST", { op: "update", id: added.id, active: false }))).json()).item.active).toBe(false);
    box.s = sess("viewer", ["homestory"]);
    const vi = (await (await cat.GET()).json()).items;
    expect(vi.every((x: { cost: number | null }) => x.cost === null)).toBe(true);
    const roman = vi.find((x: { kind: string }) => x.kind === "roman_mech");
    expect(roman.data.cells[0].cost).toBeNull();
    expect(roman.data.cells[0].sell).toBeGreaterThan(0);
    expect((await cat.POST(req("/api/estimates/catalog", "POST", { op: "update", id: added.id, active: true }))).status).toBe(403);
    box.s = sess("owner");
  });

  it("«Подобрать строки» on a hand-typed position and a chip choice re-run the smart fill", async () => {
    box.s = sess("owner");
    const e = (await (await list.POST(req("/api/estimates", "POST", {}))).json()).estimate;
    const doc = structuredClone(e.doc);
    Object.assign(doc.positions[0], { room: "Guļamistaba", width: 3.38, height: 2.49 });
    doc.positions[0].blocks[0].lines.fabric.name = "Yildiz 102";
    doc.positions[0].blocks[1].lines.fabric.name = "Blek 24 col 12";
    const saved = (await (await one.PATCH(req(`/api/estimates/${e.id}`, "PATCH", { doc, rev: e.rev }), ctx(e.id))).json()).estimate;
    const pid = saved.doc.positions[0].id;
    const r1 = await (await one.POST(req(`/api/estimates/${e.id}`, "POST", { action: "suggest", positionId: pid, rev: saved.rev }), ctx(e.id))).json();
    const p1 = r1.estimate.doc.positions[0];
    expect(p1.id).toBe(pid);
    expect(p1.blocks[0].lines.fabric.name).toBe("Yildiz 102");
    expect(p1.blocks[0].lines.fabric.why).toBeTruthy();
    const pan = p1.smart.assumptions.find((a: { key: string; item?: number }) => a.key === "panels" && a.item === 0);
    const other = /одно/.test(pan.text) ? "2" : "1";
    const r2 = await (await one.POST(req(`/api/estimates/${e.id}`, "POST", { action: "suggest", positionId: pid, rev: r1.estimate.rev, choice: { key: "panels", item: pan.item, value: other } }), ctx(e.id))).json();
    const p2 = r2.estimate.doc.positions[0];
    expect(p2.blocks[0].lines.work.qty).not.toBe(p1.blocks[0].lines.work.qty); // a pair has 4 side edges instead of 2
    expect(p2.smart.assumptions.some((a: { key: string; item?: number }) => a.key === "panels" && a.item === 0)).toBe(false);
  });

  it("H1: purchase prices never reach a role without the cost right (a reader); the estimators see them and their saves keep them", async () => {
    box.s = sess("owner");
    ai.next = null;
    const e = (await (await list.POST(req("/api/estimates", "POST", { text: TEXT }))).json()).estimate;
    const own = structuredClone(e.doc);
    own.costOther = 1500;
    own.positions[0].extras[0].cost = 900;
    own.positions[0].blocks[0].lines.fabric.cost = 700;
    const o1 = (await (await one.PATCH(req(`/api/estimates/${e.id}`, "PATCH", { doc: own, rev: e.rev }), ctx(e.id))).json()).estimate;
    const costKeys = (x: unknown): string[] => {
      const out: string[] = [];
      const walk = (v: unknown, path: string) => {
        if (Array.isArray(v)) v.forEach((y, i) => walk(y, `${path}[${i}]`));
        else if (v && typeof v === "object") for (const [k, y] of Object.entries(v)) { if (/cost/i.test(k) && typeof y === "number" && y !== 0) out.push(`${path}.${k}`); walk(y, `${path}.${k}`); }
      };
      walk(x, "");
      return out;
    };
    expect(costKeys(o1).length).toBeGreaterThan(0); // the owner sees them
    // a reader who may not write estimates (viewer, no finance flag): GET and the catalog rules carry no purchase numbers
    box.s = sess("viewer", ["homestory"]);
    const seen = (await (await one.GET(req(`/api/estimates/${e.id}`), ctx(e.id))).json()).estimate;
    expect(costKeys(seen)).toEqual([]);
    expect(costKeys(await (await cat.GET()).json())).toEqual([]);
    // review 16.12 (owner): «Маржа» for the owner AND the estimators — a manager who writes estimates sees the purchase, and their saves keep it
    box.s = sess("manager", ["homestory"]);
    const got = (await (await one.GET(req(`/api/estimates/${e.id}`), ctx(e.id))).json()).estimate;
    expect(costKeys(got).length).toBeGreaterThan(0);
    const mdoc = structuredClone(got.doc);
    mdoc.client.name = "Manager edit";
    const m1 = await (await one.PATCH(req(`/api/estimates/${e.id}`, "PATCH", { doc: mdoc, rev: got.rev }), ctx(e.id))).json();
    expect(costKeys(m1).length).toBeGreaterThan(0);
    const sug = await (await one.POST(req(`/api/estimates/${e.id}`, "POST", { action: "suggest", positionId: got.doc.positions[0].id, rev: m1.estimate.rev }), ctx(e.id))).json();
    const rf = await (await one.POST(req(`/api/estimates/${e.id}`, "POST", { action: "refresh_prices", rev: sug.estimate.rev }), ctx(e.id))).json();
    expect(rf.estimate.rev).toBeGreaterThan(sug.estimate.rev);
    // the owner still has the stored purchase prices after the manager's saves
    box.s = sess("owner");
    const back = (await (await one.GET(req(`/api/estimates/${e.id}`), ctx(e.id))).json()).estimate;
    expect(back.doc.client.name).toBe("Manager edit");
    expect(back.doc.costOther).toBe(1500);
    expect(back.doc.positions[0].extras.find((x: { name: string }) => x.name === "Sliedes").cost).toBe(900);
    expect(back.doc.positions[0].blocks[0].lines.fabric.cost).toBe(700);
    expect(back.rulesSnap.hookCost).toBe(2); // the only known purchase rate (sheet F86); work / tape purchase stays unknown (null)
    expect(back.rulesSnap.kinds.tulle.workCost).toBeNull();
  });

  it("H3: link / unlink an order returns the new document and revision; the next autosave goes through", async () => {
    box.s = sess("owner");
    const S = dbm.schema;
    const [c] = await dbm.db().insert(S.contacts).values({ name: "Anna", businesses: ["homestory"] }).returning();
    const [o] = await dbm.db().insert(S.orders).values({ number: 7002, contactId: c.id, kind: "sewing", address: "Rīga" }).returning();
    const e = (await (await list.POST(req("/api/estimates", "POST", {}))).json()).estimate;
    const l = (await (await one.POST(req(`/api/estimates/${e.id}`, "POST", { action: "link_order", orderId: o.id }), ctx(e.id))).json()).estimate;
    expect(l.rev).toBe(e.rev + 1);
    expect(l.doc.client.name).toBe("Anna");
    const ok = await one.PATCH(req(`/api/estimates/${e.id}`, "PATCH", { doc: { ...l.doc, notes: "x" }, rev: l.rev }), ctx(e.id));
    expect(ok.status).toBe(200);
    // deleting the order leaves the estimate unlinked (FK on delete set null, 0045)
    await dbm.db().delete(S.orders).where((await import("drizzle-orm")).eq(S.orders.id, o.id));
    expect((await (await one.GET(req(`/api/estimates/${e.id}`), ctx(e.id))).json()).estimate.orderId).toBeNull();
  });

  it("M2: refresh / «Подобрать строки» / chips keep hand-typed prices and hand-added lines of a smart position", async () => {
    box.s = sess("owner");
    ai.next = null;
    const e = (await (await list.POST(req("/api/estimates", "POST", { text: TEXT }))).json()).estimate;
    const doc = structuredClone(e.doc);
    doc.positions[0].blocks[0].lines.fabric.price = 1234;
    doc.positions[0].extras.push({ id: "handline1", name: "Atsējs", variant: "zelts", qty: 2, unit: "gab.", price: 1500, discount: 0, auto: null, rail: false, cost: null, why: null, needs: null, sv: null });
    const s1 = (await (await one.PATCH(req(`/api/estimates/${e.id}`, "PATCH", { doc, rev: e.rev }), ctx(e.id))).json()).estimate;
    const pid = s1.doc.positions[0].id;
    const keep = (est: { doc: typeof doc }) => {
      expect(est.doc.positions[0].blocks[0].lines.fabric.price).toBe(1234);
      expect(est.doc.positions[0].extras.some((x: { id: string; price: number }) => x.id === "handline1" && x.price === 1500)).toBe(true);
    };
    const r1 = (await (await one.POST(req(`/api/estimates/${e.id}`, "POST", { action: "refresh_prices", rev: s1.rev }), ctx(e.id))).json()).estimate;
    keep(r1);
    const r2 = (await (await one.POST(req(`/api/estimates/${e.id}`, "POST", { action: "suggest", positionId: pid, rev: r1.rev }), ctx(e.id))).json()).estimate;
    keep(r2);
    const a = r2.doc.positions[0].smart.assumptions.find((x: { options?: unknown[] }) => x.options?.length);
    const r3 = (await (await one.POST(req(`/api/estimates/${e.id}`, "POST", { action: "suggest", positionId: pid, rev: r2.rev, choice: { key: a.key, item: a.item, value: a.options[a.options.length - 1].value } }), ctx(e.id))).json()).estimate;
    keep(r3);
  });

  it("formulas: edited smart rules (validated) apply to new estimates only; «вернуть как было» restores", async () => {
    box.s = sess("owner");
    ai.next = null;
    const old = (await (await list.POST(req("/api/estimates", "POST", { text: TEXT }))).json()).estimate;
    const qty0 = old.doc.positions[0].blocks[0].lines.fabric.qty; // Yildiz 2.4 × 2 + 0.18 → 5.0
    expect(qty0).toBe(5);
    const { rules } = await (await cat.GET()).json();
    const { DEFAULT_SMART_RULES } = await import("@/lib/estimates/smart");
    const smart = structuredClone(DEFAULT_SMART_RULES);
    smart.allowance.light = 0.5;
    expect((await cat.POST(req("/api/estimates/catalog", "POST", { op: "rules", rules: { ...rules, smart: { ...smart, hooksPerM: -1 } } }))).status).toBe(400);
    const ok = await (await cat.POST(req("/api/estimates/catalog", "POST", { op: "rules", rules: { ...rules, smart } }))).json();
    expect(ok.rules.smart.allowance.light).toBe(0.5);
    const fresh = (await (await list.POST(req("/api/estimates", "POST", { text: TEXT }))).json()).estimate;
    expect(fresh.doc.positions[0].blocks[0].lines.fabric.qty).toBe(5.3); // 4.8 + 0.5
    expect(fresh.doc.positions[0].blocks[0].lines.fabric.why).toMatch(/0\.5/);
    const again = (await (await one.GET(req(`/api/estimates/${old.id}`), ctx(old.id))).json()).estimate;
    expect(again.doc.positions[0].blocks[0].lines.fabric.qty).toBe(qty0); // saved estimates keep their numbers
    await cat.POST(req("/api/estimates/catalog", "POST", { op: "rules", rules: { ...rules, smart: DEFAULT_SMART_RULES } }));
    expect((await (await list.POST(req("/api/estimates", "POST", { text: TEXT }))).json()).estimate.doc.positions[0].blocks[0].lines.fabric.qty).toBe(5);
  });

  it("«по умолчанию для новых смет» from a formula: rules.smart / rules / price, validated, owner-manager only; only new estimates change", async () => {
    box.s = sess("owner");
    ai.next = null;
    const def = (key: string, value: number) => cat.POST(req("/api/estimates/catalog", "POST", { op: "default", key, value }));
    const old = (await (await list.POST(req("/api/estimates", "POST", { text: TEXT }))).json()).estimate;
    const fab0 = old.doc.positions[0].blocks[0].lines.fabric;
    expect(fab0.qty).toBe(5);
    expect(fab0.fx.k.a).toBe("smart:allowance.light"); // the formula says where its coefficient lives
    // the hand formula of the old estimate survives an autosave and a reload
    const doc = structuredClone(old.doc);
    doc.positions[0].blocks[1].lines.fabric.qty = 5.6; doc.positions[0].blocks[1].lines.fabric.qf = "2.4 × 2 + 0.8";
    const saved = (await (await one.PATCH(req(`/api/estimates/${old.id}`, "PATCH", { doc, rev: old.rev }), ctx(old.id))).json()).estimate;

    expect((await def("smart:allowance.light", 0.3)).status).toBe(200);
    expect((await def("smart:families.draper.passes", 6)).status).toBe(200);
    expect((await def("rules:kinds.tulle.allowance", 0.25)).status).toBe(200);
    expect((await def("price:montage:rail_m", 17)).status).toBe(200);
    for (const [k, v] of [["smart:hooksPerM", -1], ["smart:nope.x", 1], ["smart:families.nobody.passes", 3], ["smart:families.draper.pattern", 1], ["rules:montage.nope", 1], ["price:no:such", 1], ["kinds.tulle.fold", 2], ["smart:roleRatio.tulle", 9]] as const) {
      expect((await def(k, v)).status, k).toBe(422);
    }
    const { rules, items } = await (await cat.GET()).json();
    expect(rules.smart.allowance.light).toBe(0.3);
    expect(rules.smart.families.find((f: { key: string }) => f.key === "draper").passes).toBe(6);
    expect(rules.kinds.tulle.allowance).toBe(0.25);
    expect(items.find((i: { code: string }) => i.code === "montage:rail_m").price).toBe(1700);
    expect(rules.montage.perMeter).toBe(1700);

    // a new estimate is calculated with the new defaults
    const fresh = (await (await list.POST(req("/api/estimates", "POST", { text: TEXT }))).json()).estimate;
    expect(fresh.doc.positions[0].blocks[0].lines.fabric).toMatchObject({ qty: 5.1, fx: { v: { a: 0.3 } } }); // ⌈4.8 + 0.3⌉
    // the old one keeps its numbers, also after «Подобрать строки» (its rules are frozen), and its hand formula
    const r1 = await (await one.POST(req(`/api/estimates/${old.id}`, "POST", { action: "suggest", positionId: saved.doc.positions[0].id, rev: saved.rev }), ctx(old.id))).json();
    expect(r1.estimate.doc.positions[0].blocks[0].lines.fabric.qty).toBe(5);
    expect(r1.estimate.doc.positions[0].blocks[1].lines.fabric).toMatchObject({ qty: 5.6, qf: "2.4 × 2 + 0.8" });
    const again = (await (await one.GET(req(`/api/estimates/${old.id}`), ctx(old.id))).json()).estimate;
    expect(again.doc.positions[0].blocks[1].lines.fabric.qf).toBe("2.4 × 2 + 0.8");

    // only the owner and the estimators (owner 15.12): a manager who writes HomeStory estimates may; a reader, staff, a Polar-only manager may not
    box.s = sess("viewer", ["homestory"]);
    expect((await def("smart:allowance.light", 0.18)).status).toBe(403);
    box.s = sess("staff", ["homestory"]);
    expect((await def("smart:allowance.light", 0.18)).status).toBe(403);
    box.s = sess("manager", ["polar"]);
    expect((await def("smart:allowance.light", 0.18)).status).toBe(403);
    box.s = sess("manager", ["homestory"]);
    expect((await def("smart:allowance.light", 0.31)).status).toBe(200);
    expect((await (await cat.GET()).json()).rules.smart.allowance.light).toBe(0.31);
    const svc = await import("@/lib/estimates/service");
    expect(svc.canEditRules(sess("manager", ["homestory"]) as never)).toBe(true);
    expect(svc.canEditRules(sess("owner") as never)).toBe(true);
    expect(svc.canEditRules(sess("viewer", ["homestory"]) as never)).toBe(false);
    box.s = sess("owner");
    const { DEFAULT_SMART_RULES } = await import("@/lib/estimates/smart");
    await cat.POST(req("/api/estimates/catalog", "POST", { op: "rules", rules: { ...rules, kinds: { ...rules.kinds, tulle: { ...rules.kinds.tulle, allowance: 0.18 } }, smart: DEFAULT_SMART_RULES } }));
    await def("price:montage:rail_m", 16);
  });

  it("a hand formula with words is live: saved with a stale number, stored with the row's value; a new height on the next save follows", async () => {
    box.s = sess("owner");
    ai.next = null;
    const e = (await (await list.POST(req("/api/estimates", "POST", { text: TEXT }))).json()).estimate;
    const doc = structuredClone(e.doc);
    const w = doc.positions[0].blocks[1].lines.work;
    w.qty = 1; w.qf = "высота × 12 + лента × 3";
    const s1 = (await (await one.PATCH(req(`/api/estimates/${e.id}`, "PATCH", { doc, rev: e.rev }), ctx(e.id))).json()).estimate;
    const tape1 = s1.doc.positions[0].blocks[1].lines.tape.qty ?? 0;
    expect(s1.doc.positions[0].blocks[1].lines.work).toMatchObject({ qf: "высота × 12 + лента × 3" });
    expect(s1.doc.positions[0].blocks[1].lines.work.qty).toBeCloseTo(2.6 * 12 + tape1 * 3, 2);
    const doc2 = structuredClone(s1.doc); doc2.positions[0].height = 2.8;
    const s2 = (await (await one.PATCH(req(`/api/estimates/${e.id}`, "PATCH", { doc: doc2, rev: s1.rev }), ctx(e.id))).json()).estimate;
    expect(s2.doc.positions[0].blocks[1].lines.work.qty).toBeCloseTo(2.8 * 12 + tape1 * 3, 2);
  });

  it("rights: staff and a Polar-only manager get 403; a viewer reads but cannot write", async () => {
    box.s = sess("staff", ["homestory"]);
    expect((await list.GET(req("/api/estimates"))).status).toBe(403);
    box.s = sess("manager", ["polar"]);
    expect((await list.GET(req("/api/estimates"))).status).toBe(403);
    expect((await list.POST(req("/api/estimates", "POST", {}))).status).toBe(403);
    box.s = sess("viewer", ["homestory"]);
    expect((await list.GET(req("/api/estimates"))).status).toBe(200);
    expect((await list.POST(req("/api/estimates", "POST", {}))).status).toBe(403);
    box.s = sess("owner");
  });
});

describe("bot intent «смета»", () => {
  it("keyword or a dictated measurement; questions and tasks are not estimates", async () => {
    const { estimateIntent } = await import("@/lib/estimates/bot");
    expect(estimateIntent("Смета: кухня 2,4 на 2,6 тюль")).toMatchObject({ match: true, explicit: true, body: "кухня 2,4 на 2,6 тюль" });
    expect(estimateIntent("tāme virtuve 2.4x2.6")).toMatchObject({ match: true, explicit: true });
    expect(estimateIntent("спальня окно 1.8 на 2.5, тюль Peri, карниз")).toMatchObject({ match: true, explicit: false });
    expect(estimateIntent("Анне: позвонить Иванову завтра")).toMatchObject({ match: false });
    expect(estimateIntent("сколько стоит тюль 2 на 3?")).toMatchObject({ match: false });
    expect(estimateIntent("сметана купить").match).toBe(false);
  });
});
