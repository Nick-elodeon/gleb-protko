/**
 * 4C: the questionnaire never reaches the AI. Contexts built from `waivers`, from the health consent of `consent_records` and
 * from the badge are refused by `runAgent` (class C3): the model client is never called, nothing of the context is stored in
 * `ai_runs`, and the code of 4C does not import the AI module at all.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { useTestEnv } from "./setup-db";
import { resetW4c } from "./w4c-setup";
import { fixture } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let ai: typeof import("@/lib/ai");
let client: typeof import("@/lib/ai/client");
let cls: typeof import("@/lib/ai/classes");
let H: typeof import("@/lib/health/service");
let C: typeof import("@/lib/consent");
let mut: typeof import("@/lib/mutate");
let envm: typeof import("@/lib/env");
const T = () => dbm.schema;
let ownerId = "", contactId = "";
const actor = () => ({ kind: "user" as const, id: ownerId });

beforeAll(async () => {
  dbm = await import("@/lib/db");
  ai = await import("@/lib/ai");
  client = await import("@/lib/ai/client");
  cls = await import("@/lib/ai/classes");
  H = await import("@/lib/health/service");
  C = await import("@/lib/consent");
  mut = await import("@/lib/mutate");
  envm = await import("@/lib/env");
  await resetW4c();
  const out = z.object({ ok: z.boolean() });
  ai.defineAgent({
    key: "t_waiver_row", title: "Анкета строкой", purpose: "x", input: z.object({}), output: out,
    context: async () => ({ facts: { waiver: (await dbm.db().select().from(T().waivers))[0] } }),
  });
  ai.defineAgent({
    key: "t_waiver_ids", title: "Анкета ids", purpose: "x", input: z.object({}), output: out,
    // innocent-looking key names: only the values give it away
    context: async () => ({ facts: { client: { info: (await dbm.db().select().from(T().consentRecords))[0] } } }),
  });
  ai.defineAgent({
    key: "t_badge", title: "Бейдж", purpose: "x", input: z.object({}), output: out,
    context: async () => ({ facts: { client: { healthBadge: (await H.healthBadge(contactId)).badge } } }),
  });
  ai.defineAgent({
    key: "t_flagged", title: "Flagged", purpose: "x", input: z.object({}), output: out,
    context: async () => ({ facts: { visit: { flaggedItems: "abc" } } }),
  });
  ai.defineAgent({
    key: "t_clean", title: "Чисто", purpose: "x", input: z.object({}), output: out,
    context: async () => ({ facts: { brand: { name: "Polar" }, date: "2026-11-15" } }),
  });
});
afterAll(async () => { client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; envm.resetEnvCache();
  await dbm.db().execute(sql`truncate waivers, consent_records, ai_runs, agent_settings, ai_config, users, tasks, notifications, subscriptions, audit_log, domain_events, contacts restart identity cascade`);
  const { clearSettingsCache } = await import("@/lib/settings");
  clearSettingsCache();
  const [o] = await dbm.db().insert(T().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }).returning();
  ownerId = o.id;
  const [c] = await dbm.db().insert(T().contacts).values({ name: "Анна", phone: "+37129000002", businesses: ["polar"] }).returning();
  contactId = c.id;
  await mut.withTx((tx) => H.signWaiver(tx, { contactId, items: ["pacemaker", "pressure"], signedName: "Анна Тест", ipHash: "h", actor: { kind: "client_link", id: "l" } }));
});

describe("the AI gateway never receives questionnaire data (class C3)", () => {
  for (const key of ["t_waiver_row", "t_waiver_ids", "t_badge", "t_flagged"]) {
    it(`${key}: runAgent refuses (special_category), the model is not called, ai_runs keeps no context`, async () => {
      const f = fixture(() => ({ ok: true }));
      client.setFixtureClient(f.client);
      const r = await ai.runAgent(key, null, {}, actor());
      expect(r.reason).toBe("special_category");
      expect(f.calls.length).toBe(0);
      const runs = await dbm.db().select().from(T().aiRuns).where(eq(T().aiRuns.agentKey, key));
      expect(runs.length).toBeGreaterThan(0);
      for (const run of runs) {
        expect(run.mode).toBe("human");
        expect(run.input).toBeNull(); // nothing of the context is stored
        // `issues` names the offending KEY (e.g. «waiver»), never a value
        const { issues: _issues, ...rest } = run;
        expect(JSON.stringify(rest)).not.toMatch(/health_data|pacemaker|needs_review|waiver:|flagged_items/i);
      }
      await expect(ai.requestAiForStep(r.aiStepTaskId!, actor())).rejects.toThrow();
      expect(f.calls.length).toBe(0);
    });
  }

  it("control: a clean context still reaches the model", async () => {
    const f = fixture(() => ({ ok: true }));
    client.setFixtureClient(f.client);
    const r = await ai.runAgent("t_clean", null, {}, actor());
    expect(r.reason).toBeUndefined();
    expect(f.calls.length).toBe(1);
  });

  it("the scanner itself: questionnaire keys and the health-consent purpose are C3", () => {
    for (const bad of [{ waivers: [] }, { a: { flagged_items: "x" } }, { a: { health_badge: "ok" } }, { a: { reviewNoteEnc: "x" } }, { purpose: "health_data" }, { v: "waiver:v1-draft" }]) {
      const s = cls.scanForForbidden(bad);
      expect(s.forbiddenKeys.length > 0 || s.specialText, JSON.stringify(bad)).toBe(true);
    }
    expect(cls.AI_FIELD_CLASS["waiver"]).toBe("C3");
    expect(cls.scanForForbidden({ brand: { name: "Polar" }, purpose: "marketing_whatsapp" })).toEqual({ forbiddenKeys: [], specialText: false });
  });

  it("the code of 4C (consent, health, /w, /book) does not import the AI module", () => {
    const roots = ["src/lib/health", "src/lib/consent", "src/app/(public)/w", "src/app/(public)/book", "src/components/consent"];
    const files: string[] = [];
    const walk = (d: string) => { for (const e of readdirSync(d)) { const p = path.join(d, e); if (statSync(p).isDirectory()) walk(p); else if (/\.(ts|tsx)$/.test(e)) files.push(p); } };
    for (const r of roots) walk(path.resolve(process.cwd(), r));
    expect(files.length).toBeGreaterThan(10);
    for (const f of files) expect(readFileSync(f, "utf8"), f).not.toMatch(/from\s+["'](@\/lib\/ai|(\.\.?\/)+ai)(\/|["'])|@anthropic-ai/);
  });

  it("the consent journal holds the health consent, but a context with it is refused; marketing consents are plain C1/C2", async () => {
    expect((await C.consentOverview(contactId)).rows.map((r) => r.purpose)).toContain("health_data");
    const f = fixture(() => ({ ok: true }));
    client.setFixtureClient(f.client);
    const r = await ai.runAgent("t_waiver_ids", null, {}, actor());
    expect(r.reason).toBe("special_category");
  });
});
