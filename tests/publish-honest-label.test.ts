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
  await legacyIsPolar();
});
/** Старый единый ключ Instagram (env) принадлежит Polar: так владелец ответил в «Подключено». */
const legacyIsPolar = async () => (await import("@/lib/settings")).setSetting("content.ig_legacy_business", "polar");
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
    expect(a.title).toMatch(/^Одобрить «.+»$/u); // round 3: the glossary title, the channels are in the line
    expect(preview.manual).toBe(false);
    const v = verbs.verbsFor("post.publish", { instagram: !preview.manual });
    expect(v.type).toBe("yesno");
    expect(v.yes).toMatch(/^Одобрить и выложить в Instagram/u);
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
    expect(a.title).toMatch(/^Одобрить «.+»$/u);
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

describe("старый единый ключ Instagram считается только своему бизнесу", () => {
  const settings = () => import("@/lib/settings");
  const targetsOf = async (business: "polar" | "homestory") => {
    const { resolveTargets } = await import("@/lib/content/publish/deliveries");
    const post = await mkPost({ business }, 2);
    return resolveTargets(post, ["instagram"]);
  };
  const caps = async () => (await import("@/lib/decisions/access")).loadCapabilities();

  it("чей ключ не известно: ни одному бизнесу, у обоих «Опубликуете сами», очередь шлёт пакетом", async () => {
    setIg(true);
    await dbm.db().execute(sql`delete from settings where key = 'content.ig_legacy_business'`);
    (await settings()).clearSettingsCache();
    for (const b of ["polar", "homestory"] as const) {
      expect(await pp.instagramState(b)).toMatchObject({ connected: false, handle: null, label: expect.stringMatching(/опубликуете сами/u) });
      expect((await targetsOf(b))[0]).toMatchObject({ manual: true, connectionId: null });
    }
    expect((await caps()).instagram).toEqual({ polar: false, homestory: false });
  });

  it("владелец сказал «это Polar»: Polar по ключу, HomeStory пакетом", async () => {
    setIg(true);
    await (await settings()).setSetting("content.ig_legacy_business", "polar");
    expect((await pp.instagramState("polar")).connected).toBe(true);
    expect((await targetsOf("polar"))[0]).toMatchObject({ manual: false, note: "по старому токену Instagram" });
    expect(await pp.instagramState("homestory")).toMatchObject({ connected: false, label: expect.stringMatching(/опубликуете сами/u) });
    expect((await targetsOf("homestory"))[0]).toMatchObject({ manual: true });
    expect((await caps()).instagram).toEqual({ polar: true, homestory: false });
  });

  it("имя аккаунта совпало с именем бренда: определяется само, без ответа владельца", async () => {
    setIg(false);
    const { saveConnection } = await import("@/lib/instagram");
    await saveConnection({ igUserId: "1784", token: "IGAAtoken-legacy-1234567890", mode: "instagram", username: "homestory.riga" });
    await dbm.db().execute(sql`delete from settings where key = 'content.ig_legacy_business'`);
    (await settings()).clearSettingsCache();
    expect(await pp.instagramState("homestory")).toMatchObject({ connected: true, handle: "@homestory.riga" });
    expect((await pp.instagramState("polar")).connected).toBe(false);
    expect((await caps()).instagram).toEqual({ polar: false, homestory: true });
  });

  it("свой аккаунт бизнеса сильнее старого ключа; у второго бизнеса остаётся ключ", async () => {
    setIg(true);
    await (await settings()).setSetting("content.ig_legacy_business", "polar");
    const conns = await import("@/lib/content/publish/connections");
    await conns.saveConnection({ business: "homestory", channel: "instagram", externalId: "9001", username: "homestory.riga", token: "IGAAtoken-hs-1234567890", scopes: conns.PUBLISH_SCOPES.instagram, status: "active" });
    expect(await pp.instagramState("homestory")).toMatchObject({ connected: true, handle: "@homestory.riga" });
    const t = (await targetsOf("homestory"))[0];
    expect(t).toMatchObject({ manual: false, note: null });
    expect(t.connectionId).toBeTruthy();
    expect((await pp.instagramState("polar")).connected).toBe(true);
  });

  it("карточка «Подключено» по бизнесам называет, где публикуется само, а где вы", async () => {
    const { connectionCards } = await import("@/components/settings/connections");
    const base = { ai: true, telegram: true, metaAds: false, googleAds: false, altegio: true, email: true };
    const card = connectionCards({ ...base, instagram: { connected: true, byBusiness: [{ business: "polar", connected: true, handle: "@polarclub" }, { business: "homestory", connected: false, handle: null }] } }).find((c) => c.key === "instagram")!;
    expect(card.text).toBe("Polar: @polarclub, публикуется само. HomeStory: публикуете сами.");
    const none = connectionCards({ ...base, instagram: { connected: false, byBusiness: [{ business: "polar", connected: false, handle: null }, { business: "homestory", connected: false, handle: null }] } }).find((c) => c.key === "instagram")!;
    expect(none.connected).toBe(false);
    expect(none.text).toBe("Polar: публикуете сами. HomeStory: публикуете сами.");
  });
});
