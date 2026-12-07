import { it, expect, beforeAll } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";
useTestEnv();
beforeAll(async () => { await resetDb(); });

it("auto pick: photos with people only with a valid organic consent, never minors or expired/revoked", async () => {
  const { db, schema } = await import("@/lib/db");
  const { and, eq } = await import("drizzle-orm");
  const { autoPickPeopleOk } = await import("@/lib/pool/published-import");
  const mk = async (title: string, peopleState: string, extra: Record<string, unknown> = {}) => {
    const [a] = await db().insert(schema.assets).values({ kind: "image", mime: "image/jpeg", storageKey: "pool/k" + Math.random(), sizeBytes: 1, sha256: String(Math.random()), source: "web", business: "polar", visibility: "private", dataClass: "C1" } as never).returning();
    const [m] = await db().insert(schema.materialItems).values({ kind: "photo", business: "polar", assetId: a!.id, state: "ready", title, ingestState: "done", peopleState, ...extra } as never).returning();
    return m!.id;
  };
  const consent = async (materialId: string, o: { until?: Date; revoked?: boolean } = {}) => db().insert(schema.materialConsents).values({ materialId, scope: "photo_organic", basis: "verbal_logged", policyVersion: "sign:v1", validUntil: o.until ?? new Date(Date.now() + 86_400_000), ...(o.revoked ? { revokedAt: new Date() } : {}) } as never);
  const none = await mk("none", "none");
  const ok = await mk("people ok", "present"); await consent(ok);
  const noConsent = await mk("people no consent", "present");
  const expired = await mk("expired", "present"); await consent(expired, { until: new Date(Date.now() - 1000) });
  const revoked = await mk("revoked", "present"); await consent(revoked, { revoked: true });
  const minor = await mk("minor", "present", { minorsPossible: true }); await consent(minor);
  const rows = await db().select({ id: schema.materialItems.id }).from(schema.materialItems).where(and(eq(schema.materialItems.business, "polar"), autoPickPeopleOk()));
  const ids = new Set(rows.map((r) => r.id));
  expect(ids.has(none)).toBe(true); expect(ids.has(ok)).toBe(true);
  for (const x of [noConsent, expired, revoked, minor]) expect(ids.has(x)).toBe(false);
});
