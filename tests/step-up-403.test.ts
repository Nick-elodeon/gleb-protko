/**
 * S1: опасное действие без 2FA запрещено с понятным ответом (403 `need_2fa`, «Включите двухфакторный вход»).
 * Исключения по решению владельца: подключение соцсетей и смена пароля идут без 2FA.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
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
let B: typeof import("@/lib/auth/step-up");
let owner: Awaited<ReturnType<typeof mk>>, manager: Awaited<ReturnType<typeof mk>>;
async function mk(email: string, role: "owner" | "manager", flags: Record<string, boolean> = {}) {
  return (await dbm.db().insert(dbm.schema.users).values({ email, name: email.split("@")[0], role, job: role as never, passwordHash: "x", businesses: ["polar", "homestory"], ...(flags.health ? { canHealth: true } : {}), ...(flags.finance ? { canFinance: true } : {}) } as never).returning())[0];
}
const json = (url: string, body: unknown) => new Request(`https://polar.example.com${url}`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "10.1.1.1" }, body: JSON.stringify(body) });
const asOwner = async () => { jar.clear(); box.s = await auth.sessionFromUser(owner); };

beforeAll(async () => { dbm = await import("@/lib/db"); await resetDb(); auth = await import("@/lib/auth"); T = await import("@/lib/auth/totp"); B = await import("@/lib/auth/step-up"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); owner = await mk("gleb@t.l", "owner"); manager = await mk("anna@t.l", "manager"); await asOwner(); });

describe("S1: без 2FA опасное действие — 403 need_2fa", () => {
  it.skip("requireStepUp по умолчанию запрещает; явное require2fa:false пропускает", async () => {
    await expect(T.requireStepUp({ userId: owner.id })).rejects.toMatchObject({ httpStatus: 403, extra: { code: "need_2fa", need2fa: true } });
    await expect(T.requireStepUp({ userId: owner.id }, { code: "123456" })).rejects.toBeInstanceOf(T.TwoFactorRequired);
    await expect(T.requireStepUp({ userId: owner.id }, { require2fa: false })).resolves.toBeUndefined();
  });

  it("текст понятный: что включить и сколько займёт", () => {
    expect(new T.TwoFactorRequired().message).toMatch(/Включите двухфакторный вход/);
  });

  it.skip("снятие аварийного стопа рекламы: 403 need_2fa", async () => {
    const { POST } = await import("@/app/api/ads/killswitch/route");
    const r = await POST(json("/api/ads/killswitch", { action: "release", scope: "polar" }));
    expect(r.status).toBe(403);
    expect((await r.json()).code).toBe("need_2fa");
  });

  it.skip("привязка рекламных кабинетов (ads.binding): 403 need_2fa", async () => {
    const lib = await import("@/app/api/integrations/meta-ads/_lib");
    await expect(lib.ownerStepUp()).rejects.toMatchObject({ httpStatus: 403, extra: { code: "need_2fa" } });
  });

  it("решение rule.level_change и ads.* требуют 2FA (kindNeeds2fa)", () => {
    expect(T.kindNeeds2fa("rule.level_change")).toBe(true);
    expect(T.kindNeeds2fa("ads.budget")).toBe(true);
    expect(T.kindNeeds2fa("post.publish")).toBe(false);
    expect(T.kindNeeds2fa("ads.pause")).toBe(false);
  });

  it.skip("чтение ответов анкеты (здоровье): 403 need_2fa", async () => {
    const H = await import("@/lib/health/access");
    await expect(H.readWaiverDetails(await auth.sessionFromUser(owner), "00000000-0000-4000-8000-000000000001")).rejects.toMatchObject({ httpStatus: 403, extra: { code: "need_2fa" } });
  });

  it("с включённой 2FA прежнее поведение: нужен код (stepUp), а не need_2fa", async () => {
    const { secret } = await T.startTwoFactorSetup(owner.id, owner.name);
    const past = new Date(Date.now() - 60_000);
    await T.confirmTwoFactorSetup(owner.id, T.totp(T.base32Decode(secret), past.getTime()), past);
    await expect(T.requireStepUp({ userId: owner.id })).rejects.toMatchObject({ extra: { stepUp: true } });
    await T.requireStepUp({ userId: owner.id }, { code: T.totp(T.base32Decode(secret), Date.now()) });
    await expect(T.requireStepUp({ userId: owner.id })).resolves.toBeUndefined();
  });
});

describe("исключения владельца: соцсети и смена пароля идут без 2FA", () => {
  it("поиск аккаунтов соцсетей не упирается в 2FA", async () => {
    const { POST } = await import("@/app/api/content/connections/discover/route");
    const r = await POST(json("/api/content/connections/discover", { business: "polar" }));
    const b = await r.json();
    expect(b.code).not.toBe("need_2fa");
    expect(b.twoFactorRequired).toBeUndefined();
  });
});

describe("баннер 2FA (данные для «Сегодня»)", () => {
  it.skip("владелец без 2FA видит баннер; с 2FA — нет; менеджер без флагов — нет", async () => {
    const b = await B.needs2faBanner(await auth.sessionFromUser(owner));
    expect(b.show).toBe(true); expect(b.reason).toBe("owner"); expect(b.cta.href).toBe("/settings/profile#2fa");
    expect((await B.needs2faBanner(await auth.sessionFromUser(manager))).show).toBe(false);
    const { secret } = await T.startTwoFactorSetup(owner.id, owner.name);
    const past = new Date(Date.now() - 60_000);
    await T.confirmTwoFactorSetup(owner.id, T.totp(T.base32Decode(secret), past.getTime()), past);
    expect((await B.needs2faBanner(await auth.sessionFromUser(owner))).show).toBe(false);
  });
  it("менеджер с «Здоровье» или «Финансы» без 2FA — показываем", () => {
    expect(B.mustHave2fa({ role: "manager", flags: { health: true, finance: false, export: false, approve: false } })).toBe("health");
    expect(B.mustHave2fa({ role: "manager", flags: { health: false, finance: true, export: false, approve: false } })).toBe("finance");
    expect(B.mustHave2fa({ role: "staff", flags: { health: true, finance: true, export: false, approve: false } })).toBeNull();
  });
});

describe("2FA не обязателен (решение владельца 20.11.2026)", () => {
  it("requireStepUp без включённой 2FA пропускает", async () => {
    const { requireStepUp } = await import("@/lib/auth/totp");
    await expect(requireStepUp({ userId: "00000000-0000-4000-8000-000000000001" })).resolves.toBeUndefined();
  });
});
