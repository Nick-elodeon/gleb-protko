/**
 * ANWIS nightly price list check with the database: the same PDF → nothing; a changed PDF (other ETag / size, other sha256) →
 * stored, prices marked «possibly outdated», the owner told ONCE (the next nights say nothing new); a newer edition under the next
 * file name → told once; a failed check keeps the state and shows the error. HTTP and storage are fakes: Anwis is never called.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/notify/telegram", () => ({ deliverTelegram: async () => undefined }));
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: vi.fn(), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let chk: typeof import("@/lib/suppliers/anwis/check");
let pl: typeof import("@/lib/suppliers/anwis/pricelist");
const D = () => dbm.db();
const S = () => dbm.schema;

const PDF_OLD = Buffer.from("%PDF-1.7 edition 2/2026");
const PDF_NEW = Buffer.from("%PDF-1.7 edition 3/2026 — new prices");
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/** A fake anwis.home.pl: `file` is what the URL serves; `next` = the …LIST3.pdf exists. */
const site = { file: PDF_OLD, etag: "\"a1\"", next: false, down: false, gets: 0, heads: 0 };
const http = async (url: string, method: "HEAD" | "GET") => {
  if (site.down) throw new TypeError("fetch failed");
  if (url.endsWith("LIST3.pdf")) return new Response(null, { status: site.next ? 200 : 404 });
  if (method === "HEAD") { site.heads++; return new Response(null, { status: 200, headers: { etag: site.etag, "content-length": String(site.file.length), "last-modified": "Wed, 01 Jul 2026 08:43:52 GMT" } }); }
  site.gets++;
  return new Response(site.file, { status: 200 });
};
const stored: string[] = [];
const store = async (key: string) => { stored.push(key); };

beforeAll(async () => {
  dbm = await import("@/lib/db");
  chk = await import("@/lib/suppliers/anwis/check");
  pl = await import("@/lib/suppliers/anwis/pricelist");
});
beforeEach(async () => {
  await resetDb();
  Object.assign(site, { file: PDF_OLD, etag: "\"a1\"", next: false, down: false, gets: 0, heads: 0 });
  stored.length = 0;
});

/** The repo's price list as if its PDF were PDF_OLD. */
const list = () => ({ ...pl.anwisList(), pdf: { sha256: sha(PDF_OLD), bytes: PDF_OLD.length, pages: 443 } });
const owner = async () => (await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner" }).returning())[0];
const alerts = async (uid: string) => (await D().select().from(S().notifications).where(eq(S().notifications.userId, uid))).filter((n) => n.kind === "ops_alert");

describe("ANWIS price list check", () => {
  it("same file: one HEAD, no download, not outdated, no notification", async () => {
    const u = await owner();
    const r = await chk.checkAnwisPriceList(new Date("2026-12-16T01:20:00Z"), { http, store, list: list() });
    expect(r).toMatchObject({ changed: false, same: true, downloaded: false, notified: false });
    expect(site.gets).toBe(0);
    const st = await chk.anwisState();
    expect(st.status).toBe("ok");
    expect(st.lastCheckAt?.toISOString()).toBe("2026-12-16T01:20:00.000Z");
    expect(chk.outdatedOf(st.fields, list())).toBe(false);
    // the next night: headers known → still no download
    await chk.checkAnwisPriceList(new Date("2026-12-17T01:20:00Z"), { http, store, list: list() });
    expect(site.gets).toBe(0);
    expect(await alerts(u.id)).toHaveLength(0);
  });

  it("changed file: stored, marked outdated, the owner told ONCE", async () => {
    const u = await owner();
    await chk.checkAnwisPriceList(new Date("2026-12-16T01:20:00Z"), { http, store, list: list() });
    Object.assign(site, { file: PDF_NEW, etag: "\"b2\"" });
    const r1 = await chk.checkAnwisPriceList(new Date("2026-12-17T01:20:00Z"), { http, store, list: list() });
    expect(r1).toMatchObject({ changed: true, downloaded: true, notified: true });
    expect(stored).toEqual([`suppliers/anwis/${sha(PDF_NEW)}.pdf`]);
    const st = await chk.anwisState();
    expect(st.fields.changedSha).toBe(sha(PDF_NEW));
    expect(chk.outdatedOf(st.fields, list())).toBe(true);
    const r2 = await chk.checkAnwisPriceList(new Date("2026-12-18T01:20:00Z"), { http, store, list: list() });
    expect(r2).toMatchObject({ changed: true, downloaded: false, notified: false });
    const a = await alerts(u.id);
    expect(a).toHaveLength(1);
    expect(a[0].title).toContain("Anwis");
    expect(stored).toHaveLength(1);
  });

  it("a newer edition under the next file name → told once", async () => {
    const u = await owner();
    site.next = true;
    const r = await chk.checkAnwisPriceList(new Date("2026-12-16T01:20:00Z"), { http, store, list: list() });
    expect(r.nextUrl).toMatch(/PRICE_LIST3\.pdf$/);
    await chk.checkAnwisPriceList(new Date("2026-12-17T01:20:00Z"), { http, store, list: list() });
    expect(await alerts(u.id)).toHaveLength(1);
    expect(chk.outdatedOf((await chk.anwisState()).fields, list())).toBe(true);
  });

  it("the site does not answer: status error with the reason, the known state kept", async () => {
    await chk.checkAnwisPriceList(new Date("2026-12-16T01:20:00Z"), { http, store, list: list() });
    site.down = true;
    const r = await chk.checkAnwisPriceList(new Date("2026-12-17T01:20:00Z"), { http, store, list: list() });
    expect(r.error).toContain("fetch failed");
    const st = await chk.anwisState();
    expect(st.status).toBe("error");
    expect(st.lastError).toContain("fetch failed");
    expect(st.fields.sha256).toBe(sha(PDF_OLD));
    expect(st.lastOkAt?.toISOString()).toBe("2026-12-16T01:20:00.000Z");
  });
});
