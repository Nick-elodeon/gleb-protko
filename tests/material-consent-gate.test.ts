/** M1-11: consents by purpose. Pure gate + post approval, revocation (hold, tasks, SLA), minors, renewal, personal links, erasure. */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { mkMaterial } from "./pool-helpers";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { ingestAsset: "ingest-asset", tgFetch: "tg-fetch", generatePost: "generate-post", renderPost: "render-post", publishPost: "publish-post", notify: "notify" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }) }));

let dbm: typeof import("@/lib/db");
let C: typeof import("@/lib/pool/consent");
const D = () => dbm.db();
const S = () => dbm.schema;
const OWNER = { kind: "user" as const, id: "" };
let contactId: string;

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  C = await import("@/lib/pool/consent");
  const [u] = await D().insert(S().users).values({ email: "o@local", name: "Глеб", role: "owner", job: "owner" as never, passwordHash: "x" }).returning();
  OWNER.id = u.id;
  const [c] = await D().insert(S().contacts).values({ name: "Анна Клиент", business: "polar" } as never).returning();
  contactId = c.id;
});

const gate = (m: Partial<Parameters<typeof C.gateMaterial>[0]> = {}, cons: Parameters<typeof C.gateMaterial>[1] = [], p: "organic" | "paid_ads" = "organic") => C.gateMaterial({
  kind: "photo", state: "inbox", holdReason: null, deletedAt: null, sensitive: false, minorsPossible: false, peopleState: "none",
  rights: "own", rightsUntil: null, rightsConfirmedAt: null, sourceState: "live", ...m,
} as never, cons, p);
const cons = (o: Record<string, unknown>) => ({ scope: "photo_organic", basis: "verbal_logged", contactId: null, guardian: false, validUntil: new Date(Date.now() + 86_400_000), revokedAt: null, ...o }) as never;

describe("gate by purpose (pure)", () => {
  it("no people: both purposes pass; unknown people block; sensitive caption blocks", () => {
    expect(gate().ok).toBe(true);
    expect(gate({}, [], "paid_ads").ok).toBe(true);
    expect(gate({ peopleState: "unknown" }).ok).toBe(true); // owner 13.12: own posts never wait for the people mark
    expect(gate({ peopleState: "unknown" }, [], "paid_ads")).toMatchObject({ ok: false, code: "people_unknown" });
    expect(gate({ sensitive: true })).toMatchObject({ ok: false, code: "sensitive" });
  });
  it("people: the quick mark covers organic only; ads need a personal written/online consent", () => {
    const quick = cons({});
    expect(gate({ peopleState: "present" }).ok).toBe(true);
    expect(gate({ peopleState: "present" }, [quick]).ok).toBe(true);
    expect(gate({ peopleState: "present" }, [quick], "paid_ads")).toMatchObject({ ok: false, code: "people_no_personal_consent" });
    const personal = cons({ scope: "photo_paid_ads", basis: "online_checkbox", contactId: "c1" });
    expect(gate({ peopleState: "present" }, [personal], "paid_ads").ok).toBe(true);
    expect(gate({ peopleState: "present" }, [cons({ scope: "photo_paid_ads", basis: "verbal_logged", contactId: "c1" })], "paid_ads").ok).toBe(false);
  });
  it("revoked or expired consents do not count", () => {
    expect(gate({ peopleState: "present" }, [cons({ scope: "photo_paid_ads", basis: "written_form", contactId: "c1", revokedAt: new Date() })], "paid_ads").ok).toBe(false);
    expect(gate({ peopleState: "present" }, [cons({ scope: "photo_paid_ads", basis: "written_form", contactId: "c1", validUntil: new Date(Date.now() - 1000) })], "paid_ads").ok).toBe(false);
  });
  it("minors: ads and AI never; organic only with a guardian's written consent", () => {
    expect(gate({ minorsPossible: true }, [], "paid_ads")).toMatchObject({ ok: false, code: "minors_ads" });
    expect(gate({ minorsPossible: true, peopleState: "present" }, [cons({})])).toMatchObject({ ok: false, code: "minors_no_guardian" });
    expect(gate({ minorsPossible: true, peopleState: "present" }, [cons({ basis: "written_form", contactId: "p", guardian: true })]).ok).toBe(true);
  });
  it("a forward needs the owner's rights confirmation; a hold blocks everything", () => {
    expect(gate({ rights: "third_party" })).toMatchObject({ ok: false, code: "rights" });
    expect(gate({ rights: "third_party", rightsConfirmedAt: new Date() }).ok).toBe(true);
    expect(gate({ rights: "third_party", rightsConfirmedAt: new Date() }, [], "paid_ads")).toMatchObject({ ok: false, code: "rights_paid" });
    expect(gate({ state: "hold" })).toMatchObject({ ok: false, code: "on_hold" });
  });
});

describe("publication gate on approval", () => {
  it("an own post with an unchecked photo is approved (owner 13.12); a held photo is not", async () => {
    const posts = await import("@/lib/posts");
    const m = await mkMaterial({ peopleState: "unknown", state: "hold" } as never);
    const post = await posts.createPost({ format: "post", language: "ru", brief: "t", assetIds: [m.assetId] } as never);
    await D().update(S().posts).set({ status: "ready", renderedAssetIds: [m.assetId] } as never).where(eq(S().posts.id, post.id)).catch(() => undefined);
    await expect(C.assertPostMaterialsAllowed(post.id)).rejects.toThrow(/Нельзя использовать материал/);
    await D().update(S().materialItems).set({ state: "ready" } as never).where(eq(S().materialItems.id, m.id));
    await expect(C.assertPostMaterialsAllowed(post.id)).resolves.toBeUndefined();
  });
});

describe("revocation", () => {
  it("a personal consent for ads: grant, then revoke → material on hold, 3-working-day task for a published post, creative task", async () => {
    const [col] = await D().insert(S().materialCollections).values({ kind: "shoot", sourceRef: "t:rev" }).returning();
    const m = await mkMaterial({ peopleState: "present" });
    await D().insert(S().materialCollectionItems).values({ collectionId: col.id, materialId: m.id });
    await C.grantPersonalConsent({ contactId, scope: "photo_paid_ads", basis: "written_form", collectionId: col.id, source: "staff", actor: OWNER });
    expect((await C.checkMaterials([m.id], "paid_ads"))[0].outcome.ok).toBe(true);
    // used by a published post and by an ad creative
    const [post] = await D().insert(S().posts).values({ format: "post", language: "ru", status: "published", caption: "Ледяной пост", business: "polar" } as never).returning();
    await D().insert(S().materialUsages).values([{ materialId: m.id, assetId: m.assetId, postId: post.id, role: "source" }, { materialId: m.id, assetId: m.assetId, adObjectId: "00000000-0000-4000-8000-0000000000aa", role: "ad_creative" }]);
    await C.revokePersonalConsent(contactId, "photo_paid_ads", OWNER, "Клиент написал: уберите");
    const [after] = await D().select().from(S().materialItems).where(eq(S().materialItems.id, m.id));
    expect(after.state).toBe("hold");
    expect(after.holdReason).toMatch(/consent_revoked/);
    expect((await C.checkMaterials([m.id], "paid_ads"))[0].outcome.ok).toBe(false);
    const tasks = await D().select().from(S().tasks);
    const take = tasks.find((t) => /Снять публикацию/.test(t.title))!;
    const pause = tasks.find((t) => /паузу/.test(t.title))!;
    expect(take && pause).toBeTruthy();
    const days = (take.dueAt!.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(2.9);
    expect(days).toBeLessThan(6); // 3 WORKING days (weekends add up to 2 more)
    // idempotent: revoking again creates no duplicate tasks
    await C.revokePersonalConsent(contactId, "photo_paid_ads", OWNER, "ещё раз");
    expect((await D().select().from(S().tasks)).filter((t) => /Снять публикацию/.test(t.title))).toHaveLength(1);
  });

  it("addWorkingDays skips weekends", () => {
    const fri = new Date("2026-11-20T10:00:00Z");
    expect(C.addWorkingDays(fri, 3).toISOString().slice(0, 10)).toBe("2026-11-25");
  });
});

describe("renewal at 24 months and personal consent links", () => {
  it("a consent ending within 30 days makes ONE task, once", async () => {
    const m = await mkMaterial({ peopleState: "present" });
    await D().insert(S().materialConsents).values({ materialId: m.id, scope: "photo_organic", basis: "verbal_logged", policyVersion: "sign:v1", obtainedAt: new Date(Date.now() - 700 * 86_400_000), validUntil: new Date(Date.now() + 10 * 86_400_000) });
    expect(await C.syncConsentRenewals()).toBeGreaterThan(0);
    const n1 = (await D().select().from(S().tasks)).filter((t) => /продл/i.test(t.title)).length;
    await C.syncConsentRenewals();
    expect((await D().select().from(S().tasks)).filter((t) => /продл/i.test(t.title)).length).toBe(n1);
  });

  it("the consent link lists «кто не дал согласия» until the person signs", async () => {
    const [col] = await D().insert(S().materialCollections).values({ kind: "shoot", sourceRef: "t:link" }).returning();
    const m = await mkMaterial({ peopleState: "present" });
    await D().insert(S().materialCollectionItems).values({ collectionId: col.id, materialId: m.id });
    const [c3] = await D().insert(S().contacts).values({ name: "Мария", business: "polar" } as never).returning();
    const link = await C.createConsentLink(col.id, c3.id, OWNER);
    expect(link.path).toMatch(/^\/pc\//);
    expect((await C.whoDidNotConsent(col.id))[0]).toMatchObject({ contactId: c3.id, status: "pending" });
    expect((await C.checkMaterials([m.id], "paid_ads"))[0].outcome.ok).toBe(false);
    await C.grantPersonalConsent({ contactId: c3.id, scope: "photo_paid_ads", basis: "online_checkbox", collectionId: col.id, source: "link", actor: { kind: "system" } });
    expect((await C.whoDidNotConsent(col.id))[0].status).toBe("granted");
    expect((await C.checkMaterials([m.id], "paid_ads"))[0].outcome.ok).toBe(true);
  });
});

describe("erasure of a client", () => {
  it("revokes their personal photo consents and holds their materials", async () => {
    const [c2] = await D().insert(S().contacts).values({ name: "Пётр", business: "polar" } as never).returning();
    const m = await mkMaterial({ peopleState: "present" });
    await C.grantPersonalConsent({ contactId: c2.id, scope: "photo_paid_ads", basis: "written_form", materialIds: [m.id], source: "staff", actor: OWNER });
    const n = await dbm.db().transaction((tx) => C.revokeAllForContact(tx, c2.id, OWNER));
    expect(n).toBe(1);
    const [after] = await D().select().from(S().materialItems).where(eq(S().materialItems.id, m.id));
    expect(after.state).toBe("hold");
    const [row] = await D().select().from(S().materialConsents).where(and(eq(S().materialConsents.materialId, m.id), eq(S().materialConsents.contactId, c2.id)));
    expect(row.revokedAt).not.toBeNull();
  });
});
