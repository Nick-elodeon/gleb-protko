/** Shared helpers of the package E tests: users, posts with media, a scripted fixture adapter, a cookie jar for route calls. */
import { eq, sql } from "drizzle-orm";
import { resetDb } from "./setup-db";
import type { Network, PublishAdapter, PublishHooks, PublishResult, PublishSpec, Auth } from "@/lib/content/publish/types";

export const jar = new Map<string, string>();
export const enqueued: { name: string; data: Record<string, unknown>; opts?: unknown }[] = [];

export async function freshDb() {
  await resetDb();
  const { db } = await import("@/lib/db");
  await db().execute(sql`truncate domain_events, automation_rules, automation_runs restart identity cascade`);
}

export type Users = { owner: string; manager: string; approver: string; staff: string };
export async function mkUsers(): Promise<Users> {
  const { db, schema } = await import("@/lib/db");
  const mk = async (key: string, over: Partial<typeof schema.users.$inferInsert>) =>
    (await db().insert(schema.users).values({ email: `${key}@t.local`, name: key, passwordHash: "x", ...over }).returning())[0].id;
  return {
    owner: await mk("owner", { role: "owner" }),
    manager: await mk("manager", { role: "manager" }),
    approver: await mk("approver", { role: "manager", canApprove: true, approveLimitCents: 500_000 }),
    staff: await mk("staff", { role: "staff", job: "smm" } as never),
  };
}

export async function loginAs(userId: string) {
  const { db, schema } = await import("@/lib/db");
  const auth = await import("@/lib/auth");
  const [u] = await db().select().from(schema.users).where(eq(schema.users.id, userId));
  jar.clear();
  await auth.createSession({ userId: u.id, name: u.name, role: u.role, pv: auth.passwordVersion(u.passwordHash) });
}

export async function mkPost(over: Partial<typeof import("@/lib/db/schema").posts.$inferInsert> = {}, assetCount = 1) {
  const { db, schema } = await import("@/lib/db");
  const assets = [];
  for (let i = 0; i < assetCount; i++) {
    const [a] = await db().insert(schema.assets).values({ kind: "image", storageKey: `out/e5-${Math.random().toString(36).slice(2)}.jpg`, mime: "image/jpeg", bytes: 200_000, width: 1080, height: 1350, source: "render" }).returning();
    assets.push(a);
  }
  const [p] = await db().insert(schema.posts).values({
    business: "polar", format: assetCount > 1 ? "carousel" : "post", language: "ru", caption: "Новая сессия холода", hashtags: ["#polarrecoveryclub", "#cold"],
    status: "ready", outputAssetIds: assets.map((a) => a.id), ...over,
  }).returning();
  return p;
}

export type Script = (call: number, hooks: PublishHooks, spec: PublishSpec, auth: Auth) => Promise<PublishResult>;
export class FixtureAdapter implements PublishAdapter {
  calls = 0;
  specs: PublishSpec[] = [];
  auths: Auth[] = [];
  constructor(public network: Network, public script: Script = ok, public opts: { supportsStory?: boolean; issues?: { code: string; message: string }[] } = {}) {}
  supports = (format: string) => (format === "story" ? this.opts.supportsStory !== false : true);
  check = () => this.opts.issues ?? [];
  async publish(auth: Auth, spec: PublishSpec, hooks: PublishHooks) { this.calls++; this.specs.push(spec); this.auths.push(auth); return this.script(this.calls, hooks, spec, auth); }
  async health() { return { ok: true, username: "fx" }; }
  async recent() { return [{ id: "r1", permalink: "https://example.test/p/1", createdAt: new Date().toISOString(), text: "Новая сессия" }]; }
}
export const ok: Script = async (n, hooks) => {
  await hooks.beforeSubmit();
  const id = `fx-${n}`;
  await hooks.onPublished(id);
  return { remoteIds: [id], permalink: `https://example.test/p/${id}` };
};
