/**
 * П8: the label of the `post.publish` card says the truth. Instagram connected → «Опубликовать … в Instagram» (goes out only after «Да»);
 * not connected → «Опубликуйте сами: пакет готов» (type «Сделайте сами», nothing goes out). The studio shows the same before the build.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { freshDb, mkPost, mkUsers } from "./e5-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { publishPost: "publish-post" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));

let dbm: typeof import("@/lib/db"), envm: typeof import("@/lib/env");
let ap: typeof import("@/lib/approvals/posts"), verbs: typeof import("@/lib/approvals/verbs"), pp: typeof import("@/lib/content/photo-post"), T: typeof import("@/lib/content/photo-texts");
const IG = { id: process.env.IG_USER_ID, tok: process.env.IG_ACCESS_TOKEN };

beforeAll(async () => {
  dbm = await import("@/lib/db"); envm = await import("@/lib/env"); await freshDb();
  ap = await import("@/lib/approvals/posts"); verbs = await import("@/lib/approvals/verbs"); pp = await import("@/lib/content/photo-post"); T = await import("@/lib/content/photo-texts");
});
afterAll(async () => { process.env.IG_USER_ID = IG.id; process.env.IG_ACCESS_TOKEN = IG.tok; envm.resetEnvCache(); await freshDb(); await dbm.closeDb(); });
beforeEach(async () => {
  await dbm.db().execute(sql`truncate posts, post_events, assets, publication_deliveries, social_connections, approvals, users, ig_account, settings restart identity cascade`);
  await mkUsers();
});
const setIg = (on: boolean) => {
  if (on) { process.env.IG_USER_ID = IG.id; process.env.IG_ACCESS_TOKEN = IG.tok; } else { delete process.env.IG_USER_ID; delete process.env.IG_ACCESS_TOKEN; }
  envm.resetEnvCache();
};
async function card() {
  const p = await mkPost({ origin: "photo", format: "carousel", status: "ready", caption: "Новая сессия холода" }, 3);
  const id = await ap.ensurePostApproval(p.id);
  expect(id).toBeTruthy();
  const [a] = await dbm.db().select().from(dbm.schema.approvals).where(eq(dbm.schema.approvals.id, id!));
  return { p, a: a!, preview: a!.preview as { manual?: boolean; slides?: number } };
}

describe("честная метка карточки post.publish", () => {
  it("Instagram подключён: «Опубликовать … в Instagram», глагол «Да» — публикация, сама она не уходит", async () => {
    setIg(true);
    const { a, preview } = await card();
    expect(a.title).toMatch(/^Опубликовать «.+» в Instagram$/u);
    expect(preview.manual).toBe(false);
    const v = verbs.verbsFor("post.publish", { instagram: !preview.manual });
    expect(v.type).toBe("yesno");
    expect(v.yes).toMatch(/^Опубликовать в Instagram/u);
    expect((await pp.instagramState("polar")).label).toBe(T.PHOTO_TEXT.igOn);
    expect(await dbm.db().select().from(dbm.schema.publicationDeliveries)).toHaveLength(0);
  });

  it("Instagram не подключён: «Опубликуйте сами», тип «Сделайте сами», кнопка «Скачать пакет»", async () => {
    setIg(false);
    const { a, preview } = await card();
    expect(a.title).toMatch(/^Опубликуйте сами: «.+» \(пакет готов\)$/u);
    expect(preview.manual).toBe(true);
    const v = verbs.verbsFor("post.publish", { instagram: !preview.manual });
    expect(v).toMatchObject({ type: "manual", yes: "Опубликуйте сами: пакет готов", manualPrimary: "Скачать пакет" });
    const st = await pp.instagramState("polar");
    expect(st.connected).toBe(false);
    expect(st.label).toMatch(/опубликуете сами/u);
  });

  it("подключение по бизнесу: у Polar аккаунт есть — «Опубликуется в @…», у HomeStory нет — «Опубликуете сами»; карточка называет аккаунт", async () => {
    setIg(false);
    const conns = await import("@/lib/content/publish/connections");
    await conns.saveConnection({ business: "polar", channel: "instagram", externalId: "1784", username: "polarclub", token: "IGAAtoken-polar-1234567890", scopes: conns.PUBLISH_SCOPES.instagram, status: "active" });
    const polar = await pp.instagramState("polar");
    expect(polar).toMatchObject({ connected: true, handle: "@polarclub", label: T.PHOTO_TEXT.igOnAs("@polarclub") });
    expect(polar.label).toBe("Опубликуется в @polarclub после вашего «Да».");
    const hs = await pp.instagramState("homestory");
    expect(hs).toMatchObject({ connected: false, handle: null });
    expect(hs.label).toMatch(/опубликуете сами/u);
    const { a, preview } = await card();
    expect(preview.manual).toBe(false);
    expect(a.title).toMatch(/в Instagram$/u);
    expect(a.summary).toContain("Instagram @polarclub");
    // пост HomeStory на ту же сетку не уходит: у бизнеса нет своего аккаунта
    const hp = await mkPost({ origin: "photo", format: "carousel", status: "ready", caption: "Шторы в гостиной", business: "homestory" }, 3);
    const hid = await ap.ensurePostApproval(hp.id);
    const [ha] = await dbm.db().select().from(dbm.schema.approvals).where(eq(dbm.schema.approvals.id, hid!));
    expect(ha!.title).toMatch(/^Опубликуйте сами/u);
    expect((ha!.preview as { manual?: boolean }).manual).toBe(true);
  });

  it("аккаунт отозван: снова «Опубликуете сами»", async () => {
    setIg(false);
    const conns = await import("@/lib/content/publish/connections");
    const row = await conns.saveConnection({ business: "polar", channel: "instagram", externalId: "1784", username: "polarclub", token: "IGAAtoken-polar-1234567890", scopes: conns.PUBLISH_SCOPES.instagram, status: "active" });
    expect((await pp.instagramState("polar")).connected).toBe(true);
    await dbm.db().update(dbm.schema.socialConnections).set({ status: "revoked" }).where(eq(dbm.schema.socialConnections.id, row.id));
    expect(await pp.instagramState("polar")).toMatchObject({ connected: false, handle: null });
  });
});
