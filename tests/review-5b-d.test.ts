/** Review 5b (package D): the library does not delete a «failed» post that is still out on another network or waits for reconciliation. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";

import { useTestEnv } from "./setup-db";
import { resetAiDb } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let client: typeof import("@/lib/ai/client");
let envm: typeof import("@/lib/env");
const D = () => dbm.db();
const S = () => dbm.schema;
type Sess = import("@/lib/auth").Session;
const sess = (userId: string, role: Sess["role"], businesses: Sess["businesses"], job = "owner"): Sess =>
  ({ userId, role, name: "T", job: job as never, businesses, flags: { finance: false, health: false, export: false, approve: role === "owner" }, approveLimitCents: null, features: {} }) as Sess;
let owner: Sess, polarOnly: Sess, viewer: Sess;

beforeAll(async () => {
  dbm = await import("@/lib/db"); client = await import("@/lib/ai/client"); envm = await import("@/lib/env");
  await import("@/lib/content/d/agents");
  await import("@/lib/content/kinds");
});
afterAll(async () => { client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; envm.resetEnvCache();
  await resetAiDb();
  const mk = async (email: string, role: "owner" | "manager" | "viewer", job: string = "owner") => (await D().insert(S().users).values({ email, name: email, passwordHash: "x", role, job: (job === "viewer" ? "owner" : job) as never }).returning())[0];
  const o = await mk("o@t.l", "owner"), m = await mk("m@t.l", "manager", "manager"), v = await mk("v@t.l", "viewer", "viewer");
  owner = sess(o.id, "owner", ["polar", "homestory"]);
  polarOnly = sess(m.id, "manager", ["polar"], "manager");
  viewer = sess(v.id, "viewer", ["polar", "homestory"], "viewer");
  client.setFixtureClient(null);
});

describe("review 5b: library delete keeps posts with live publications", () => {
  it("a failed post with a published or unknown delivery is kept; a plain failed one is deleted", async () => {
    const lib = await import("@/lib/content/d/library");
    const mk = async () => (await D().insert(S().posts).values({ format: "post", business: "polar", status: "failed", brief: "x" }).returning())[0];
    const pub = await mk(), unk = await mk(), plain = await mk();
    const dl = (postId: string, status: string, n: string) => ({ postId, business: "polar" as const, channel: "facebook", format: "feed", requestKey: `r5b-${n}`, status: status as never });
    await D().insert(S().publicationDeliveries).values([dl(pub.id, "published", "1"), dl(unk.id, "unknown", "2"), dl(plain.id, "failed", "3")]);
    const r = await lib.organize(owner, [pub.id, unk.id, plain.id], { op: "delete" });
    expect(r).toMatchObject({ changed: 1, skipped: 2 });
    // soft delete (owner 13.12): the plain failed one leaves the Library; the two that are out stay
    expect((await lib.libraryList(owner, {})).items.map((i) => i.post.id).sort()).toEqual([pub.id, unk.id].sort());
    void polarOnly; void viewer;
  });
});
