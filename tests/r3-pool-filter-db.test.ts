/**
 * Round 3 (14.12) «Фото и видео»: after a search, Всё / Фото / Видео changed the month counts but not the grid (the client list kept the old
 * rows); «Все · N» did not follow the filter; Instagram imports showed their raw note. Private test DB + pure parts.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { useTestEnv, resetDb } from "./setup-db";
import { importNoteOf } from "@/lib/pool/import-note";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
let dbm: typeof import("@/lib/db");
beforeAll(async () => { dbm = await import("@/lib/db"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); });

describe("«Все · N», the months and the grid read one filter", () => {
  it("search + kind: count = months sum = list rows, for every kind", async () => {
    const [u] = await dbm.db().insert(dbm.schema.users).values({ email: "o@t.l", name: "o", passwordHash: "x", role: "owner", job: "owner" as never }).returning();
    const s = { userId: u!.id, role: "owner", name: "T", job: "owner", businesses: ["polar", "homestory"], flags: { finance: false, health: false, export: false, approve: true }, approveLimitCents: null, features: { "marketing.pool": true } } as never;
    const M = dbm.schema.materialItems;
    await dbm.db().insert(M).values([
      { business: "polar", kind: "photo", state: "inbox", peopleState: "none", note: "sauna evening", capturedAt: new Date(Date.UTC(2026, 10, 3)) },
      { business: "polar", kind: "photo", state: "inbox", peopleState: "none", note: "sauna morning", capturedAt: new Date(Date.UTC(2026, 11, 3)) },
      { business: "polar", kind: "video", state: "inbox", peopleState: "none", note: "sauna video", capturedAt: new Date(Date.UTC(2026, 11, 4)) },
      { business: "polar", kind: "video", state: "inbox", peopleState: "none", note: "kitchen", capturedAt: new Date(Date.UTC(2026, 11, 5)) },
    ] as never);
    const { poolCount, poolMonths, listMaterials } = await import("@/lib/pool/query");
    for (const [kind, n] of [[null, 3], ["photo", 2], ["video", 1]] as const) {
      const f = { biz: ["polar" as const], q: "sauna", kind };
      const count = await poolCount(s, { ...f, state: null });
      const months = await poolMonths(s, f);
      const list = await listMaterials(s, f);
      expect([count, months.reduce((a, m) => a + m.n, 0), list.items.length]).toEqual([n, n, n]);
    }
  });
});

describe("page wiring", () => {
  it("the grid is keyed by the filter (a new filter = a new list); «Сбросить поиск» is inside the field", () => {
    const page = readFileSync("src/app/(app)/content/pool/page.tsx", "utf8");
    expect(page).toMatch(/<PoolGrid key=\{JSON\.stringify\(sp\)\}/);
    expect(page).toMatch(/data-testid="pool-search-reset"/);
    expect(page).toMatch(/poolCount\(s, \{ \.\.\.f, state: null \}\)/);
    const grid = readFileSync("src/app/(app)/content/pool/pool-grid.tsx", "utf8");
    expect(grid).not.toMatch(/bg-ink text-white" : "bg-white text-muted ring-1 ring-line"\}`\}>\{t\("montage.start.wp1.noBrand/);
    expect(grid).toMatch(/role="radiogroup"/);
  });
  it("an Instagram import reads «Из Instagram · 18 нояб 2026» with its link apart", () => {
    expect(importNoteOf("Из Instagram (опубликовано 2026-11-18, карусель, слайд 2, ♥ 12) https://www.instagram.com/p/AbC123/")).toEqual({ label: "Из Instagram · 18 нояб 2026", href: "https://www.instagram.com/p/AbC123/" });
    expect(importNoteOf("Своя заметка")).toBeNull();
  });
});
