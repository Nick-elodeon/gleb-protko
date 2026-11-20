/** П9: смена ролей и прав в api/team: без 2FA ничего не требуется (решение владельца 20.11); кто включил 2FA сам, подтверждает кодом. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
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
let team: typeof import("@/lib/crm/team");
let owner: Awaited<ReturnType<typeof mk>>, anna: Awaited<ReturnType<typeof mk>>;
async function mk(email: string, role: "owner" | "manager") {
  return (await dbm.db().insert(dbm.schema.users).values({ email, name: email.split("@")[0], role, job: role as never, passwordHash: "x", businesses: ["polar", "homestory"] } as never).returning())[0];
}
const patch = async (id: string, body: unknown) => {
  const { PATCH } = await import("@/app/api/team/[id]/route");
  return PATCH(new Request(`https://polar.example.com/api/team/${id}`, { method: "PATCH", headers: { "content-type": "application/json", "x-forwarded-for": "10.2.2.2" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
};
const roleOf = async (id: string) => (await dbm.db().select().from(dbm.schema.users).where(eq(dbm.schema.users.id, id)))[0].role;
async function enable2fa() {
  const { secret } = await T.startTwoFactorSetup(owner.id, owner.name);
  const past = new Date(Date.now() - 60_000);
  await T.confirmTwoFactorSetup(owner.id, T.totp(T.base32Decode(secret), past.getTime()), past);
  return secret;
}

beforeAll(async () => { dbm = await import("@/lib/db"); await resetDb(); auth = await import("@/lib/auth"); T = await import("@/lib/auth/totp"); team = await import("@/lib/crm/team"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); jar.clear(); owner = await mk("gleb@t.l", "owner"); anna = await mk("anna@t.l", "manager"); box.s = await auth.sessionFromUser(owner); });

describe("смена ролей и прав команды", () => {
  it("какие правки считаются сменой доступа", () => {
    expect(team.changesAccess({ role: "viewer" })).toBe(true);
    expect(team.changesAccess({ job: "smm" })).toBe(true);
    expect(team.changesAccess({ flags: { finance: true } })).toBe(true);
    expect(team.changesAccess({ approveLimitEur: 100 })).toBe(true);
    expect(team.changesAccess({ name: "Анна" } as Record<string, unknown>)).toBe(false);
    expect(team.changesAccess({})).toBe(false);
  });

  it.skip("без включённой 2FA: 403 need_2fa, роль не поменялась", async () => {
    const r = await patch(anna.id, { role: "viewer" });
    expect(r.status).toBe(403);
    expect((await r.json()).code).toBe("need_2fa");
    expect(await roleOf(anna.id)).toBe("manager");
  });

  it("с 2FA без кода: stepUp; неверный код — отказ; верный код — роль меняется", async () => {
    const secret = await enable2fa();
    const none = await patch(anna.id, { role: "viewer" });
    expect(none.status).toBe(403);
    expect((await none.json()).stepUp).toBe(true);
    expect(await roleOf(anna.id)).toBe("manager");

    const bad = await patch(anna.id, { role: "viewer", code: "000000" });
    expect(bad.status).toBe(403);
    expect(await roleOf(anna.id)).toBe("manager");

    const ok = await patch(anna.id, { role: "viewer", code: T.totp(T.base32Decode(secret), Date.now()) });
    expect(ok.status).toBe(200);
    expect(await roleOf(anna.id)).toBe("viewer");
  });

  it("имя и закрытие доступа без кода (это не смена роли)", async () => {
    const r = await patch(anna.id, { name: "Анна Б." });
    expect(r.status).toBe(200);
  });
});
