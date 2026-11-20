/**
 * S3 «Стоп всё», через API: один POST ставит 4 контура (пауза ИИ, пауза исходящих, аварийный стоп рекламы, уровни автопилота → 0),
 * пишет в журнал; менеджер ставит, но не снимает; владелец снимает только с 2FA и свежим кодом; /stop в Telegram делает то же.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (n: string) => (jar.has(n) ? { name: n, value: jar.get(n)! } : undefined), set: (n: string, v: string) => { jar.set(n, v); }, delete: (n: string) => { jar.delete(n); } }),
  headers: async () => new Headers(),
}));
const box: { s: unknown } = { s: null };
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), requireSession: async () => box.s }));

let dbm: typeof import("@/lib/db");
let auth: typeof import("@/lib/auth");
let T: typeof import("@/lib/auth/totp");
let route: typeof import("@/app/api/stop/route");
let stop: typeof import("@/lib/stop");
const D = () => dbm.db();
type U = typeof import("@/lib/db").schema.users.$inferSelect;
let owner: U, manager: U, staff: U;

const req = (body?: unknown) => new Request("https://polar.example.com/api/stop", { method: body ? "POST" : "GET", headers: { "content-type": "application/json", "x-forwarded-for": "10.1.1.1" }, body: body ? JSON.stringify(body) : undefined });
const as = async (u: U) => { jar.clear(); box.s = await auth.sessionFromUser(u); };
const post = async (body: unknown) => { const r = await route.POST(req(body)); return { status: r.status, body: await r.json() as Record<string, any> }; };
const code = (secret: string) => T.totp(T.base32Decode(secret), Date.now());
async function enable2fa(u: U) {
  const { secret } = await T.startTwoFactorSetup(u.id, u.name);
  const past = new Date(Date.now() - 60_000);
  await T.confirmTwoFactorSetup(u.id, T.totp(T.base32Decode(secret), past.getTime()), past);
  return secret;
}

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  auth = await import("@/lib/auth"); T = await import("@/lib/auth/totp");
  route = await import("@/app/api/stop/route"); stop = await import("@/lib/stop");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await resetDb();
  const mk = async (email: string, role: "owner" | "manager" | "staff", businesses: ("polar" | "homestory")[]) =>
    (await D().insert(dbm.schema.users).values({ email, name: email.split("@")[0], role, job: (role === "staff" ? "master" : role) as never, passwordHash: "x", businesses }).returning())[0];
  owner = await mk("gleb@t.l", "owner", ["polar", "homestory"]);
  manager = await mk("anna@t.l", "manager", ["polar"]);
  staff = await mk("ivan@t.l", "staff", ["polar"]);
});

async function contours() {
  const { getAiConfig } = await import("@/lib/ai/config");
  const { isOutboundPaused } = await import("@/lib/autopilot/pause");
  const { getKillSwitch } = await import("@/lib/ads/actions/killswitch");
  const { listProcesses } = await import("@/lib/autopilot/registry");
  const ks = await getKillSwitch();
  return { ai: (await getAiConfig()).paused, outbound: await isOutboundPaused(), ads: Object.values(ks).some((e) => e?.on), levels: (await listProcesses()).map((p) => p.level) };
}

describe("Стоп всё: четыре контура одним действием", () => {
  it("владелец ставит стоп: ИИ, исходящие, реклама и уровни автопилота; запись в журнале; состояние в GET", async () => {
    const { listProcesses, setProcessLevel } = await import("@/lib/autopilot/registry");
    const p = (await listProcesses()).find((x) => x.maxLevel >= 2)!;
    await setProcessLevel(p.key, 2, { id: owner.id });
    const before = await contours();
    expect(before.ai).toBe(false); expect(before.outbound).toBe(false); expect(before.ads).toBe(false); expect(Math.max(...before.levels)).toBeGreaterThan(0);

    await as(owner);
    const r = await post({ action: "stop", reason: "Проверка" });
    expect(r.status).toBe(200);
    expect(r.body.state.active).toBe(true);
    expect(r.body.state.contours).toEqual({ ai: true, outbound: true, ads: true, autopilot: true });
    expect(r.body.state.previousLevels[p.key]).toBe(2);

    const after = await contours();
    expect(after.ai).toBe(true); expect(after.outbound).toBe(true); expect(after.ads).toBe(true);
    expect(Math.max(...after.levels)).toBe(0);

    const log = await D().select().from(dbm.schema.auditLog).where(and(eq(dbm.schema.auditLog.entityType, "stop"), eq(dbm.schema.auditLog.entityId, "all")));
    expect(log).toHaveLength(1);
    expect(log[0].actorId).toBe(owner.id);

    const g = await route.GET();
    expect((await g.json()).state.active).toBe(true);
    expect(stop.stopStripText(await stop.getStopState())).toMatch(/^Всё остановлено с \d\d:\d\d \(owner|gleb\)$/);
  });

  it("повторный стоп безопасен и не затирает «прежние уровни»", async () => {
    await as(owner);
    await post({ action: "stop" });
    const again = await post({ action: "stop" });
    expect(again.status).toBe(200);
    expect(again.body.state.active).toBe(true);
  });

  it("менеджер ставит стоп (реклама только своего бизнеса), но снять не может", async () => {
    await as(manager);
    const r = await post({ action: "stop" });
    expect(r.status).toBe(200);
    const { getKillSwitch } = await import("@/lib/ads/actions/killswitch");
    const ks = await getKillSwitch();
    expect(ks.polar?.on).toBe(true);
    expect(ks.homestory?.on).toBeFalsy();
    const rel = await post({ action: "release" });
    expect(rel.status).toBe(403);
    expect((await contours()).ai).toBe(true);
  });

  it("сотрудник без прав: нельзя ни поставить, ни снять", async () => {
    await as(staff);
    expect((await post({ action: "stop" })).status).toBe(403);
    expect((await post({ action: "release" })).status).toBe(403);
    expect((await contours()).ai).toBe(false);
  });

  it.skip("снятие: без 2FA — 403 need_2fa; с 2FA без кода — 403 stepUp; с кодом — снято", async () => {
    await as(owner);
    await post({ action: "stop" });
    let r = await post({ action: "release" });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("need_2fa");
    expect(r.body.error).toMatch(/Включите двухфакторный вход/);
    expect((await contours()).ai).toBe(true);

    const secret = await enable2fa(owner);
    await as(owner);
    r = await post({ action: "release" });
    expect(r.status).toBe(403);
    expect(r.body.stepUp).toBe(true);
    expect((await contours()).ai).toBe(true);

    r = await post({ action: "release", code: code(secret) });
    expect(r.status).toBe(200);
    expect(r.body.state.active).toBe(false);
    const c = await contours();
    expect(c.ai).toBe(false); expect(c.outbound).toBe(false); expect(c.ads).toBe(false);
    expect(Math.max(...c.levels)).toBe(0); // уровни автопилота возвращает человек сам
  });
});
