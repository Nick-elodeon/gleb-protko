/**
 * «Загрузить прайс (PDF / фото)» on a real database (the model's answer mocked): the files are stored private, the lines come back
 * for review and NOTHING is written to the price; «Добавить» writes only what is ticked, never duplicates, never deletes; a price
 * change of an existing row happens only when asked; «Отменить» puts it back but leaves rows edited since; saved estimates keep
 * their snapshots; only the people who may edit the catalog can use it.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import sharp from "sharp";
import { useTestEnv, resetDb } from "./setup-db";
import { makePdf } from "./pdf-fixture";
import { ReadOutput } from "@/lib/estimates/price-import-core";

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
type Call = { key: string; input: { file: string; text: string; images: { assetId: string; page: number | null }[] } };
const ai = vi.hoisted(() => ({ answer: null as null | ((i: unknown) => unknown), calls: [] as unknown[] }));
vi.mock("@/lib/ai/run-agent", async (orig) => ({ ...(await orig<typeof import("@/lib/ai/run-agent")>()), runAgent: vi.fn(async (key: string, _e: unknown, input: unknown) => {
  ai.calls.push({ key, input });
  return ai.answer ? ai.answer(input) : { mode: "manual", runId: "r0", reason: "no_credit" };
}) }));

const sess = (role = "owner", businesses = ["homestory", "polar"]) => ({ userId: "00000000-0000-4000-8000-000000000001", role, name: "Глеб", job: "manager", businesses, flags: { finance: true, health: false, export: false, approve: false }, approveLimitCents: null, features: {} });
const calls = () => ai.calls as Call[];
/** The answer goes through the real output schema (its defaults), as runAgent does. */
const out = (rows: Record<string, unknown>[], extra: Record<string, unknown> = {}) => () => ({ mode: "ai", runId: "ra", output: ReadOutput.parse({ rows, readable: true, note: "", ...extra }) });

let imp: typeof import("@/app/api/estimates/catalog/import/route");
let cat: typeof import("@/app/api/estimates/catalog/route");
let svc: typeof import("@/lib/estimates/service");
let dbm: typeof import("@/lib/db");

beforeAll(async () => {
  await resetDb();
  dbm = await import("@/lib/db");
  imp = await import("@/app/api/estimates/catalog/import/route");
  cat = await import("@/app/api/estimates/catalog/route");
  svc = await import("@/lib/estimates/service");
  await svc.ensureCatalogSeeded(true);
});
beforeEach(() => { box.s = sess(); ai.calls.length = 0; ai.answer = null; });

const png = () => sharp({ create: { width: 80, height: 60, channels: 3, background: "#fff" } }).png().toBuffer();
const form = async (files: { name: string; type: string; body: Buffer }[]) => { const fd = new FormData(); for (const f of files) fd.append("file", new File([new Uint8Array(f.body)], f.name, { type: f.type })); return fd; };
const post = async (files: Parameters<typeof form>[0]) => imp.POST(new Request("http://x/api/estimates/catalog/import", { method: "POST", body: await form(files) }));
const put = (b: unknown) => imp.PUT(new Request("http://x/api/estimates/catalog/import", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }));
const items = async () => (await svc.listCatalogAll(true));
const byName = async (n: string) => (await items()).filter((x) => x.name === n);
const NEW = { kind: "fabric", name: "Zzz Imported 7", aliases: ["ZI 7"], price: 12.5, priceType: "sell", rollWidth: 1.4, blockKind: "blackout" };

describe("price import", () => {
  it("reads a photo: stored private without EXIF, the lines come back, nothing is written to the price", async () => {
    ai.answer = out([NEW]);
    const before = (await items()).length;
    const res = await post([{ name: "foto.png", type: "image/png", body: await png() }]);
    expect(res.status).toBe(200);
    const b = await res.json();
    expect(b.rows).toHaveLength(1);
    expect(b.rows[0]).toMatchObject({ kind: "fabric", name: "Zzz Imported 7", price: 12.5, rollWidth: 1.4, blockKind: "blackout" });
    expect(b.files).toEqual([{ name: "foto.png", ok: true, rows: 1, error: null }]);
    expect(b.canCost).toBe(true);
    expect((await items()).length).toBe(before);
    // one model call, the photo only as a private asset
    expect(calls().map((c) => c.key)).toEqual(["estimate_price_reader"]);
    const [a] = await dbm.db().select().from((await import("@/lib/db")).schema.assets);
    expect(a).toMatchObject({ visibility: "private", dataClass: "C2", mime: "image/jpeg", kind: "image" });
    expect(a.tags).toEqual(["estimate-prices"]);
    expect(calls()[0].input.images).toEqual([{ assetId: a.id, page: null }]);
  });

  it("reads a PDF with a text layer through its text; a price the text never prints is removed; a scan page goes as a picture", async () => {
    const pdf = makePdf([["Yildiz Zed 1   12,50", "Blek Zed 2   18,90"], []]);
    ai.answer = (i) => ((i as Call["input"]).text
      ? out([{ kind: "fabric", name: "Yildiz Zed 1", price: 12.5 }, { kind: "fabric", name: "Blek Zed 2", price: 19.9 }])()
      : out([{ kind: "tape", name: "Scan tape", price: 3 }])());
    const res = await post([{ name: "price.pdf", type: "application/pdf", body: pdf }]);
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    const b = await res.json();
    expect(b.rows.map((r: { name: string; price: number | null; warn: string | null }) => [r.name, r.price, r.warn])).toEqual([["Yildiz Zed 1", 12.5, null], ["Blek Zed 2", null, "price"], ["Scan tape", 3, null]]);
    const [text, scan] = calls().map((c) => c.input);
    expect(text.text).toContain("Yildiz Zed 1");
    expect(text.images).toEqual([]);
    expect(scan.images).toEqual([{ assetId: expect.any(String), page: 2 }]);
    expect(scan.text).toBe("");
  });

  it("human errors: no file, not a price file, no prices found, the reader unavailable", async () => {
    const empty = await imp.POST(new Request("http://x/api/estimates/catalog/import", { method: "POST", body: new FormData() }));
    expect(empty.status).toBe(400);
    expect((await empty.json()).error).toMatch(/PDF или фото/);
    const txt = await post([{ name: "a.docx", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", body: Buffer.from("PK\x03\x04word/") }]);
    expect(txt.status).toBe(422);
    ai.answer = out([], { readable: false, note: "Это не прайс" });
    const none = await post([{ name: "foto.png", type: "image/png", body: await png() }]);
    expect(none.status).toBe(422);
    expect((await none.json()).error).toMatch(/не нашлось цен/);
    ai.answer = null;
    const off = await post([{ name: "foto.png", type: "image/png", body: await png() }]);
    expect(off.status).toBe(503);
    expect((await off.json()).error).toMatch(/вручную/);
  });

  it("«Добавить»: creates only the ticked new lines with their fields, never duplicates, never removes", async () => {
    const before = (await items()).length;
    const rows = [
      { action: "create", kind: "fabric", name: "Zzz Imported 7", aliases: ["ZI 7"], price: 1250, cost: null, blockKind: "blackout", rollWidth: 1.4 },
      { action: "create", kind: "tape", name: "Zzz Tape 9", price: 250 },
    ];
    const r = await (await put({ op: "apply", rows })).json();
    expect(r.created).toHaveLength(2);
    expect((await items()).length).toBe(before + 2);
    const [f] = await byName("Zzz Imported 7");
    expect(f).toMatchObject({ kind: "fabric", price: 1250, origin: "manual", active: true, unit: "m" });
    expect(f.data).toMatchObject({ aliases: ["ZI 7"], blockKind: "blackout", rollWidth: 1.4 });
    // the same again (and under another spelling): nothing is added twice
    const again = await (await put({ op: "apply", rows: [rows[0], { ...rows[0], name: "zi 7", aliases: [] }] })).json();
    expect(again.created).toHaveLength(0);
    expect(again.skipped).toHaveLength(2);
    expect((await items()).length).toBe(before + 2);
  });

  it("a price change of an existing row happens only when the row is sent as an update; «Отменить» puts it back, rows edited since stay", async () => {
    const [f] = await byName("Zzz Imported 7");
    const [t9] = await byName("Zzz Tape 9");
    const r = await (await put({ op: "apply", rows: [{ action: "update", id: f.id, price: 1400 }, { action: "create", kind: "fabric", name: "Zzz Imported 8", price: 100 }] })).json();
    expect((await byName("Zzz Imported 7"))[0].price).toBe(1400);
    expect((await byName("Zzz Tape 9"))[0].price).toBe(t9.price);
    expect(r.updated[0].before).toMatchObject({ price: 1250, active: true, origin: "manual" });
    // somebody edits the new row meanwhile: its undo leaves it alone
    await cat.POST(new Request("http://x/api/estimates/catalog", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "update", id: r.created[0].id, price: 777 }) }));
    const u = await (await put({ op: "undo", created: r.created, updated: r.updated })).json();
    expect(u).toMatchObject({ removed: 0, restored: 1, kept: 1 });
    expect((await byName("Zzz Imported 7"))[0].price).toBe(1250);
    expect((await byName("Zzz Imported 8"))[0].price).toBe(777);
  });

  it("«Отменить» right after «Добавить» removes exactly the added rows", async () => {
    const before = (await items()).length;
    const r = await (await put({ op: "apply", rows: [{ action: "create", kind: "service", name: "Zzz Service 1", price: 500 }, { action: "create", kind: "rail", name: "Zzz Rail 1", price: 900 }] })).json();
    expect((await items()).length).toBe(before + 2);
    const u = await (await put({ op: "undo", created: r.created, updated: r.updated })).json();
    expect(u).toMatchObject({ removed: 2, restored: 0, kept: 0 });
    expect((await items()).length).toBe(before);
  });

  it("saved estimates keep their price snapshots: a price change in the catalog does not touch them", async () => {
    const { newDoc } = await import("@/lib/estimates/blank");
    const { rules } = await svc.calcContext();
    const e = await svc.createEstimate({ doc: newDoc({}, rules), source: "manual", sourceText: "", orderId: null, contactId: null }, { id: null });
    const snap = JSON.stringify([e.doc, e.rulesSnap, e.totalCents]);
    const [f] = await byName("Zzz Imported 7");
    await put({ op: "apply", rows: [{ action: "update", id: f.id, price: 99999 }] });
    const again = await svc.getEstimate(e.id);
    expect(JSON.stringify([again.doc, again.rulesSnap, again.totalCents])).toBe(snap);
  });

  it("only the people who may edit the catalog: a viewer / another business gets 403, nobody 401; the cost price needs the cost right", async () => {
    box.s = sess("viewer");
    expect((await post([{ name: "foto.png", type: "image/png", body: await png() }])).status).toBe(403);
    expect((await put({ op: "undo", created: [], updated: [] })).status).toBe(403);
    box.s = sess("manager", ["polar"]);
    expect((await put({ op: "undo", created: [], updated: [] })).status).toBe(403);
    box.s = null;
    expect((await put({ op: "undo", created: [], updated: [] })).status).toBe(401);
    // a manager of HomeStory without the finance flag: the purchase price is ignored
    box.s = { ...sess("manager", ["homestory"]), flags: { finance: false, health: false, export: false, approve: false } };
    const r = await put({ op: "apply", rows: [{ action: "create", kind: "fabric", name: "Zzz Manager 1", price: 100, cost: 50 }] });
    expect(r.status).toBe(200);
    const row = (await svc.listCatalogAll(true)).find((x) => x.name === "Zzz Manager 1")!;
    expect(row.price).toBe(100);
  });
});
