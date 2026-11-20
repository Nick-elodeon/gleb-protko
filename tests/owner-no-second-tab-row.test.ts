/** П7 (03-spec §3.3, §10.3): при `ui.owner_v2` у владельца нет второго ряда вкладок ни на одном рекламном экране; у специалиста и исполнителя есть. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { seedUsers } from "./helpers/seed";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
const redirect = vi.fn((to: string) => { throw new Error(`REDIRECT:${to}`); });
vi.mock("next/navigation", () => ({ redirect: (to: string) => redirect(to), notFound: () => { throw new Error("NOT_FOUND"); } }));

let dbm: typeof import("@/lib/db"); let SP: typeof import("@/lib/ads/specialist");
let u: Awaited<ReturnType<typeof seedUsers>>;
beforeAll(async () => { dbm = await import("@/lib/db"); SP = await import("@/lib/ads/specialist"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); u = await seedUsers(); redirect.mockClear(); });

const V2 = { "ui.owner_v2": true };
const src = (p: string) => readFileSync(p, "utf8");

describe("who sees the second row", () => {
  it("owner with ui.owner_v2: no; without the flag: yes (nothing changes before the switch)", async () => {
    expect(await SP.showSpecialist(u.owner, V2)).toBe(false);
    expect(await SP.showSpecialist(u.owner, {})).toBe(true);
  });
  it("a manager (the specialist role) sees it with the flag too", async () => {
    expect(await SP.showSpecialist(u.mgrPolar as never, V2)).toBe(true);
  });
  it("the executor (settings.executors) is the owner role with the specialist screens", async () => {
    await dbm.db().execute(sql`insert into settings (key, business, value) values ('executors', null, ${JSON.stringify({ emails: ["o@t.l"] })}::jsonb)`);
    expect(await SP.showSpecialist(u.owner, V2)).toBe(true);
  });
  it("a specialist screen opened by the owner leads to the owner's screen, the specialist stays", async () => {
    await expect(SP.redirectUnlessSpecialist({ ...u.owner, features: V2 } as never, "/ads/google")).rejects.toThrow("REDIRECT:/ads/google");
    await expect(SP.redirectUnlessSpecialist({ ...u.mgrPolar, features: V2 } as never, "/ads/google")).resolves.toBeUndefined();
    await expect(SP.redirectUnlessSpecialist({ ...u.owner, features: {} } as never, "/ads/google")).resolves.toBeUndefined(); // no flag: nothing hidden
  });
});

describe("every ad screen draws its second row only for the specialist", () => {
  it("/ads layout, Meta, Google, Protect and campaigns guard the rows", () => {
    expect(src("src/app/(app)/ads/layout.tsx")).toContain("{specialist && <AdsTabs");
    expect(src("src/app/(app)/ads/meta/page.tsx")).toContain("{specialist && allowed.length > 1 && <ViewTabs");
    const g = src("src/app/(app)/ads/google/page.tsx");
    expect(g).toContain("{specialist && <GoogleSubNav"); expect(g).toContain("{specialist && <GoogleViewTabs");
    expect(src("src/app/(app)/marketing/protect/page.tsx")).toContain("{specialist && <nav");
    expect(src("src/app/(app)/campaigns/page.tsx")).toContain("{specialist && <Tabs");
  });
  it("deep specialist screens send the owner away", () => {
    for (const p of ["ads/google/keywords", "ads/google/queries", "marketing/competitors", "marketing/assistant"]) expect(src(`src/app/(app)/${p}/page.tsx`)).toContain("redirectUnlessSpecialist(");
  });
  it("the owner's view of /ads has no unguarded tab component anywhere in the ad pages", () => {
    for (const p of ["ads/meta/page.tsx", "ads/google/page.tsx", "ads/layout.tsx"]) {
      const lines = src(`src/app/(app)/${p}`).split("\n").filter((l) => /<(AdsTabs|ViewTabs|GoogleViewTabs|GoogleSubNav)\b/.test(l) && !/^\s*import /.test(l));
      for (const l of lines) expect(l).toMatch(/specialist &&/);
    }
  });
});
