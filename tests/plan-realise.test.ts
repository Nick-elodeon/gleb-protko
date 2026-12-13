/**
 * «Реализовать» (owner 12.12): plan idea → one screen → «Сделать» → a draft linked to the plan item, its state on the plan card, kept over a
 * reload. Video goes through the SAME «Новый ролик» build (from-materials, mocked here: the build itself is tested elsewhere), a carousel
 * through the carousel pipeline (the queue is mocked: the tab may be closed, the worker writes it). Nothing is published.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
const enqueue = vi.fn(async (..._a: unknown[]) => "job");
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: (...a: unknown[]) => enqueue(...a), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/content/plan", notFound: () => { throw new Error("NEXT_NOT_FOUND"); }, redirect: (u: string) => { throw new Error(`NEXT_REDIRECT ${u}`); } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }), headers: async () => new Headers() }));

/** The «Новый ролик» server build as the realise screen sees it: started with the idea's text, then running / done / error / forgotten. */
const build = vi.hoisted(() => ({
  started: [] as Array<Record<string, unknown>>,
  state: null as unknown,
}));
vi.mock("@/lib/video-editor/from-materials", () => ({
  FROM_MATERIALS: { maxClips: 6 },
  mainFirst: (ids: string[], main?: string | null) => (main && ids.includes(main) ? [main, ...ids.filter((x) => x !== main)] : [...ids]),
  preflightMainOriginal: async () => undefined,
  startFromMaterials: (_s: unknown, input: Record<string, unknown>) => { build.started.push(input); return `job-${build.started.length}`; },
  fromMaterialsState: () => build.state,
  recentVideoMaterials: async () => [],
}));
vi.mock("@/lib/video-editor/service", async (orig) => ({ ...(await orig<typeof import("@/lib/video-editor/service")>()), assertVideoEnabled: async () => undefined }));
vi.mock("@/lib/ai", async (orig) => ({ ...(await orig<typeof import("@/lib/ai")>()), aiReadyFor: async () => null, aiReady: async () => true }));
const box: { s: unknown } = { s: null };
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), requireSession: async () => {
  const a = await orig<typeof import("@/lib/auth")>();
  if (!box.s) throw new a.HttpError(401, "login");
  return box.s;
}, getSession: async () => box.s }));

let dbm: typeof import("@/lib/db");
let R: typeof import("@/lib/content/d/realise");
let ideas: typeof import("@/lib/content/d/ideas");
const D = () => dbm.db();
const S = () => dbm.schema;
type Sess = import("@/lib/auth").Session;
const sess = (userId: string, role: Sess["role"], businesses: Sess["businesses"], job = "owner"): Sess =>
  ({ userId, role, name: "T", job: job as never, businesses, flags: { finance: false, health: false, export: false, approve: role === "owner" }, approveLimitCents: null, features: {} }) as Sess;
let owner: Sess, hsOnly: Sess;

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  const flags = await import("@/lib/auth/flags");
  (globalThis as { __gpFeatures?: unknown }).__gpFeatures = { at: Date.now() + 1e12, value: Object.fromEntries(Object.keys(flags.FEATURE_DEFAULTS).map((k) => [k, true])) };
  R = await import("@/lib/content/d/realise");
  ideas = await import("@/lib/content/d/ideas");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await resetDb();
  enqueue.mockClear(); build.started.length = 0; build.state = null;
  const mk = async (email: string, role: "owner" | "manager", job: string) => (await D().insert(S().users).values({ email, name: email, passwordHash: "x", role, job: job as never }).returning())[0]!;
  owner = sess((await mk("o@t.l", "owner", "owner")).id, "owner", ["polar", "homestory"]);
  hsOnly = sess((await mk("hs@t.l", "manager", "manager")).id, "manager", ["homestory"], "manager");
});

const future = () => new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10);
async function idea(o: { business?: "polar" | "homestory"; format?: "reel" | "carousel" | "post" | "story"; title?: string } = {}) {
  return ideas.createIdea(owner, { title: o.title ?? "Холодная купель после сауны", business: o.business ?? "polar", format: o.format ?? "carousel", hook: "Три минуты, которые меняют вечер", cta: "Запишитесь", date: future(), time: "18:00", details: { language: "ru" } });
}
async function photo(business: "polar" | "homestory" | null = "polar") {
  const [a] = await D().insert(S().assets).values({ kind: "image", storageKey: `pool/t/${Math.random()}.jpg`, mime: "image/jpeg", bytes: 10, dataClass: "C2", visibility: "private" }).returning();
  await D().insert(S().materialItems).values({ kind: "photo", assetId: a!.id, business, state: "ready", ingestState: "done" } as never);
  return a!.id;
}
async function video(business: "polar" | "homestory" | null = "polar") {
  const [a] = await D().insert(S().assets).values({ kind: "video", storageKey: `pool/t/${Math.random()}.mp4`, mime: "video/mp4", bytes: 10, durationSec: 30, dataClass: "C2", visibility: "private" }).returning();
  const [m] = await D().insert(S().materialItems).values({ kind: "video", assetId: a!.id, business, state: "ready", ingestState: "done" } as never).returning();
  return m!.id;
}
const reload = async (id: string) => ideas.getIdea(owner, id);

describe("Реализовать: идея без бизнеса", () => {
  it("выбор бизнеса: только доступные; выбор сохраняется на идее, дальше материалы именно этого бизнеса", async () => {
    const IB = await import("@/lib/content/d/idea-business");
    const { businessPhotoRows } = await import("@/lib/pool/business-photos");
    const i = await idea();
    await D().update(S().contentIdeas).set({ business: null }).where(eq(S().contentIdeas.id, i.id));
    expect((await reload(i.id)).business).toBeNull();
    expect(IB.ideaBusinessChoices(owner)).toEqual(["polar", "homestory"]);
    expect(IB.ideaBusinessChoices(hsOnly)).toEqual(["homestory"]);
    const pPolar = await photo("polar"), pHs = await photo("homestory");
    await expect(IB.chooseIdeaBusiness(hsOnly, i.id, "polar")).rejects.toThrow();
    await expect(IB.chooseIdeaBusiness(owner, i.id, "other")).rejects.toThrow();
    const chosen = await IB.chooseIdeaBusiness(owner, i.id, "polar");
    expect(chosen.business).toBe("polar");
    expect((await reload(i.id)).business).toBe("polar");
    const rows = (await businessPhotoRows("polar")).map(({ a }) => a.id);
    expect(rows).toContain(pPolar);
    expect(rows).not.toContain(pHs);
  });
});

describe("Реализовать: карусель", () => {
  it("идея → один запрос → карусель с фото идеи, связана с планом в обе стороны, идея «в работе», день идеи; повтор не делает второй", async () => {
    const i = await idea();
    const p1 = await photo(), p2 = await photo(null);
    const request = await R.ideaRequest(i, "ru");
    expect(request).toContain("Холодная купель после сауны");
    const st = await R.realiseIdea(owner, i.id, { format: "carousel", request, language: "ru", assetIds: [p1, p2] });
    expect(st.status).toBe("working");
    expect(st.kind).toBe("carousel");
    const after = await reload(i.id);
    expect(after.postId).toBe(st.postId);
    expect(after.status).toBe("in_work");
    const [post] = await D().select().from(S().posts).where(eq(S().posts.id, st.postId!));
    expect(post!.ideaId).toBe(i.id);
    expect(post!.format).toBe("carousel");
    expect(post!.business).toBe("polar");
    expect(request).not.toContain("Язык поста"); // the person's text is the human brief
    expect(post!.brief.startsWith(request.trim())).toBe(true);
    expect(post!.brief).toContain("Язык поста: русский"); // the machine lines are added when it is sent
    expect(post!.sourceAssetIds).toEqual([p1, p2]);
    expect(post!.scheduledAt?.toISOString()).toBe(i.plannedAt!.toISOString());
    expect(post!.status).not.toBe("published");
    // the carousel is written by the worker (the tab may be closed)
    expect(enqueue).toHaveBeenCalledWith("generateCarousel", expect.objectContaining({ postId: st.postId }));
    // a double click / second tab: the same draft, nothing new
    const again = await R.realiseIdea(owner, i.id, { format: "carousel", request, assetIds: [p1] });
    expect(again.postId).toBe(st.postId);
    expect((await D().select().from(S().posts).where(eq(S().posts.ideaId, i.id))).length).toBe(1);
    // the worker finished: «черновик готов», «Открыть» leads to the post
    await D().update(S().posts).set({ status: "ready" }).where(eq(S().posts.id, st.postId!));
    const ready = await R.realiseState(await reload(i.id));
    // (and «Назад» on the post leads back to the plan, where the person came from)
    expect(ready).toMatchObject({ status: "ready", openHref: `/content/posts/${st.postId}?returnTo=${encodeURIComponent(`/content/plan?idea=${i.id}`)}` });
    // the plan board reads the same state
    const [view] = await ideas.ideaViewsWithPosts([await reload(i.id)]);
    expect(view!.realise?.status).toBe("ready");
    // published: the plan item says so
    await D().update(S().posts).set({ status: "published" }).where(eq(S().posts.id, st.postId!));
    expect((await R.realiseState(await reload(i.id))).status).toBe("published");
  });

  it("фото другого бренда — отказ; пост без фото — просьба выбрать фото; чужой бизнес не видит идею", async () => {
    const i = await idea();
    const foreign = await photo("homestory");
    await expect(R.realiseIdea(owner, i.id, { format: "carousel", request: "Карусель про купель", assetIds: [foreign] })).rejects.toThrow();
    expect((await reload(i.id)).postId).toBeNull();
    await expect(R.realiseIdea(owner, i.id, { format: "post", request: "Пост про купель", assetIds: [] })).rejects.toThrow();
    await expect(R.realiseIdea(hsOnly, i.id, { format: "carousel", request: "Карусель про купель" })).rejects.toThrow();
  });

  it("другой формат на экране становится форматом идеи; провал → «Сделать ещё раз» даёт новый черновик, старый отвязан", async () => {
    const i = await idea({ format: "post" });
    const st = await R.realiseIdea(owner, i.id, { format: "carousel", request: "Карусель про купель" });
    expect((await reload(i.id)).format).toBe("carousel");
    await D().update(S().posts).set({ status: "failed", error: "Сбой" }).where(eq(S().posts.id, st.postId!));
    const failed = await R.realiseState(await reload(i.id));
    expect(failed).toMatchObject({ status: "failed", message: "Сбой" });
    const again = await R.realiseIdea(owner, i.id, { format: "carousel", request: "Карусель про купель" });
    expect(again.postId).not.toBe(st.postId);
    expect((await reload(i.id)).postId).toBe(again.postId);
    const [old] = await D().select().from(S().posts).where(eq(S().posts.id, st.postId!));
    expect(old!.ideaId).toBeNull();
  });
});

describe("Реализовать: Reels", () => {
  it("видео идеи → та же сборка «Новый ролик» с текстом идеи как запросом; пост Reels сразу в плане; готовый монтаж привязан к посту; перезагрузка помнит", async () => {
    const i = await idea({ format: "reel" });
    const broll = await video(), main = await video(null);
    const request = await R.ideaRequest(i, "ru");
    build.state = { status: "running", stage: "speech", note: "", progress: 0.4, startedAt: Date.now(), elapsedSec: 12 };
    const st = await R.realiseIdea(owner, i.id, { format: "reel", request, language: "ru", materialIds: [broll, main], mainId: main, speechLanguage: "ru" });
    expect(build.started).toHaveLength(1);
    expect(build.started[0]).toMatchObject({ business: "polar", materialIds: [main, broll], mainId: main, language: "ru", speechLanguage: "ru", request: expect.stringContaining(request.slice(0, 200)) });
    expect(build.started[0].request).toContain("Язык поста: русский");
    expect(st).toMatchObject({ status: "working", kind: "reel", stage: "speech", progress: 0.4 });
    // the plan item is linked at once («в работе»), the Reels post is an empty draft (nothing generated, nothing rendered)
    const linked = await reload(i.id);
    expect(linked.postId).toBe(st.postId);
    expect(linked.status).toBe("in_work");
    const [post] = await D().select().from(S().posts).where(eq(S().posts.id, st.postId!));
    expect(post).toMatchObject({ format: "reel", status: "draft", ideaId: i.id, business: "polar" });
    expect(enqueue).not.toHaveBeenCalled();
    const [view] = await ideas.ideaViewsWithPosts([linked]);
    expect(view!.realise?.status).toBe("working");

    // the build finished: its project goes to the idea's post, «Открыть» opens the montage
    const [proj] = await D().insert(S().videoProjects).values({ business: "polar", title: "Купель" }).returning();
    build.state = { status: "done", startedAt: Date.now(), elapsedSec: 90, result: { projectId: proj!.id, speech: "ok" } };
    const done = await R.realiseState(await reload(i.id));
    expect(done).toMatchObject({ status: "ready", kind: "reel", projectId: proj!.id, openHref: `/content/video/${proj!.id}`, postId: st.postId });
    const [p2] = await D().select().from(S().videoProjects).where(eq(S().videoProjects.id, proj!.id));
    expect(p2!.postId).toBe(st.postId);
    // a reload after a server restart (the build is no longer in memory): the record keeps the result
    build.state = null;
    const later = await R.realiseState(await reload(i.id));
    expect(later).toMatchObject({ status: "ready", projectId: proj!.id });
    // «Сделать» again on a ready draft makes nothing new
    const again = await R.realiseIdea(owner, i.id, { format: "reel", request, materialIds: [main] });
    expect(again.status).toBe("ready");
    expect(build.started).toHaveLength(1);
  });

  it("сборка потерялась (перезапуск) → «не получилось» словами; «Сделать ещё раз» — та же идея и тот же пост Reels, новая сборка", async () => {
    const i = await idea({ format: "reel" });
    const v = await video();
    build.state = { status: "running", stage: "prepare", startedAt: Date.now(), elapsedSec: 1 };
    const st = await R.realiseIdea(owner, i.id, { format: "reel", request: "Ролик про купель", materialIds: [v] });
    build.state = null; // the server forgot the build
    const lost = await R.realiseState(await reload(i.id));
    expect(lost.status).toBe("failed");
    expect(lost.message).toBeTruthy();
    build.state = { status: "running", stage: "prepare", startedAt: Date.now(), elapsedSec: 1 };
    const again = await R.realiseIdea(owner, i.id, { format: "reel", request: "Ролик про купель", materialIds: [v] });
    expect(again.status).toBe("working");
    expect(again.postId).toBe(st.postId);
    expect(build.started).toHaveLength(2);
    // a build error is said as the build said it
    build.state = { status: "error", startedAt: Date.now(), message: "Нет речи в основном видео" };
    expect(await R.realiseState(await reload(i.id))).toMatchObject({ status: "failed", message: "Нет речи в основном видео" });
  });

  it("видео другого бренда в Reels не попадает; без видео — просьба выбрать видео", async () => {
    const i = await idea({ format: "reel" });
    const foreign = await video("homestory");
    await expect(R.realiseIdea(owner, i.id, { format: "reel", request: "Ролик про купель", materialIds: [foreign] })).rejects.toThrow();
    await expect(R.realiseIdea(owner, i.id, { format: "reel", request: "Ролик про купель", materialIds: [] })).rejects.toThrow();
    expect(build.started).toHaveLength(0);
    expect((await reload(i.id)).postId).toBeNull();
  });
});

describe("маршруты", () => {
  const ROOT = `${process.cwd()}/src/app/api`;
  async function call(p: string, method: "GET" | "POST", s: Sess, o: { q?: string; b?: unknown } = {}) {
    const mod = (await import(`${ROOT}/${p}/route.ts`)) as Record<string, (req: Request, ctx: unknown) => Promise<Response>>;
    box.s = s;
    const res = await mod[method](new Request(`https://panel.test/api/${p}${o.q ? `?${o.q}` : ""}`, { method, headers: o.b ? { "content-type": "application/json" } : {}, body: o.b ? JSON.stringify(o.b) : undefined }), { params: Promise.resolve({}) });
    return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, unknown> | null };
  }

  it("POST «Сделать» → GET читает то же состояние (перезагрузка), чужой бизнес — 404", async () => {
    const i = await idea();
    const r = await call("content/plan/realise", "POST", owner, { b: { id: i.id, format: "carousel", request: "Карусель про купель", language: "ru" } });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const st = r.json!.state as { status: string; postId: string };
    expect(st.status).toBe("working");
    const g = await call("content/plan/realise", "GET", owner, { q: `id=${i.id}` });
    expect((g.json!.state as { postId: string }).postId).toBe(st.postId);
    expect((g.json!.idea as { postId: string }).postId).toBe(st.postId);
    expect((await call("content/plan/realise", "GET", hsOnly, { q: `id=${i.id}` })).status).toBe(404);
    expect((await call("content/plan/realise", "POST", hsOnly, { b: { id: i.id, format: "carousel", request: "x x x" } })).status).toBe(404);
  });

  it("карусель из студии по идее плана: идея получает пост и «в работе» (раньше связь была только в одну сторону)", async () => {
    const i = await idea();
    const r = await call("content/carousel", "POST", owner, { b: { business: "polar", request: "Карусель про купель", ideaId: i.id } });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const after = await reload(i.id);
    expect(after.postId).toBe(r.json!.id);
    expect(after.status).toBe("in_work");
  });
});

describe("экран «Реализовать» (как его открывает Глеб)", () => {
  async function screen(id: string, format?: string) {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { default: Page } = await import("@/app/(app)/content/plan/realise/[id]/page");
    box.s = owner;
    return renderToStaticMarkup(await Page({ params: Promise.resolve({ id }), searchParams: Promise.resolve(format ? { format } : {}) }));
  }
  it("открывается из идеи: её формат, текст как запрос, бизнес, дата; фото из пула бизнеса без чужих; одна главная кнопка «Сделать»", async () => {
    const i = await idea();
    await photo(); await photo("homestory");
    const html = await screen(i.id);
    expect(html).toContain("Холодная купель после сауны");
    expect(html).toContain("Polar");
    expect(html).toMatch(/data-testid="realise-format-carousel"[^>]*aria-checked="true"|aria-checked="true"[^>]*data-testid="realise-format-carousel"/u);
    expect(html).toContain("Три минуты, которые меняют вечер"); // the idea's text is in the request
    expect((html.match(/data-testid="realise-photo"/gu) ?? []).length).toBe(1); // the HomeStory photo is not offered
    expect((html.match(/data-testid="realise-make"/gu) ?? []).length).toBe(1);
    // `?format=reel` from the calendar: the video picker, not photos
    const reel = await screen(i.id, "reel");
    expect(reel).toContain('data-testid="realise-videos"');
    expect(reel).not.toContain('data-testid="realise-photos"');
  });
  it("round 2: «Что смонтировать» — идея простыми словами, без сырого брифа; бриф уходит в сборку скрытым контекстом", async () => {
    const i = await ideas.createIdea(owner, { title: "Та же комната, одна перемена", business: "polar", format: "reel", hook: "Hook (0-3 s): static shot of a flat room, on-screen text: 'Same sofa.'\nBeat 1 (3-6 s): hand moves the lamp", cta: "", date: future(), time: "18:00", details: { language: "lv", angle: "Показать, как одна лампа меняет комнату." } } as never);
    const html = await screen(i.id, "reel");
    const box = /data-testid="realise-request"[^>]*>([^<]*)</u.exec(html)?.[1] ?? html.match(/<textarea[^>]*>([^<]*)<\/textarea>/u)?.[1] ?? "";
    expect(box).toContain("Та же комната, одна перемена");
    expect(box).toContain("Показать, как одна лампа меняет комнату.");
    expect(box).not.toMatch(/Hook|Beat/u);
    const st = await R.realiseIdea(owner, i.id, { format: "carousel", request: "Та же комната, одна перемена.\nКоротко.", assetIds: [await photo()] }).catch((e: Error) => e);
    expect(st).not.toBeInstanceOf(Error);
    if (!(st instanceof Error) && st.postId) {
      const [post] = await D().select().from(S().posts).where(eq(S().posts.id, st.postId));
      expect(post!.brief).toContain("Коротко.");
      expect(post!.brief).toMatch(/Beat 1|Hook/u); // the technical brief is there for the builders, under the person's text
    }
  });
  it("после «Сделать» и перезагрузки: ход работы, без формы и без второй кнопки; готово — «Открыть черновик»", async () => {
    const i = await idea();
    const st = await R.realiseIdea(owner, i.id, { format: "carousel", request: "Карусель про купель" });
    const working = await screen(i.id);
    expect(working).toContain('data-testid="realise-working"');
    expect(working).not.toContain('data-testid="realise-make"');
    await D().update(S().posts).set({ status: "ready" }).where(eq(S().posts.id, st.postId!));
    const ready = await screen(i.id);
    expect(ready).toContain('data-testid="realise-ready"');
    expect(ready).toContain(`/content/posts/${st.postId}`);
    expect(ready).not.toContain('data-testid="realise-make"');
  });
  it("студия по старой ссылке идеи ведёт на этот экран", async () => {
    const i = await idea();
    const { default: Studio } = await import("@/app/(app)/content/studio/page");
    box.s = owner;
    await expect(Studio({ searchParams: Promise.resolve({ idea: i.id, format: "reel" }) })).rejects.toThrow(`NEXT_REDIRECT /content/plan/realise/${i.id}?format=reel`);
  });
});

describe("чистая часть", () => {
  it("состояние, выбор, черновик экрана и ссылки", async () => {
    const P = await import("@/lib/content/d/realise-pure");
    const rec = { kind: "reel" as const, at: new Date(0).toISOString(), by: "u", postId: "p", language: "ru" as const, jobId: "j" };
    expect(P.realiseStateOf({ ideaFormat: "reel", postId: null, rec: null, post: null }).status).toBe("idle");
    expect(P.realiseStateOf({ ideaFormat: "reel", postId: "p", rec, post: { id: "p", status: "draft" }, job: { status: "running", stage: "render", elapsedSec: 5 } })).toMatchObject({ status: "working", stage: "render" });
    expect(P.realiseStateOf({ ideaFormat: "reel", postId: "p", rec: { ...rec, projectId: "v" }, post: { id: "p", status: "draft" } })).toMatchObject({ status: "ready", openHref: "/content/video/v" });
    expect(P.realiseStateOf({ ideaFormat: "carousel", postId: "p", rec: null, post: { id: "p", status: "pending_approval" } })).toMatchObject({ status: "ready", openHref: "/content/posts/p" });
    expect(P.mayStart({ status: "working" })).toBe(false);
    expect(P.mayStart({ status: "failed" })).toBe(true);
    expect(P.pickProblem("reel", { photos: 3, videos: 0 })).toBe("need_video");
    expect(P.pickProblem("carousel", { photos: 0, videos: 0 })).toBeNull();
    expect(P.pickProblem("post", { photos: 0, videos: 2 })).toBe("need_photo");
    expect(P.readRealiseDraft(JSON.stringify({ format: "reel", request: "x", language: "lv", photos: [], videos: ["a"], main: "a", edited: true }))).toMatchObject({ format: "reel", videos: ["a"], edited: true });
    expect(P.readRealiseDraft("{bad")).toBeNull();
    expect(P.realiseHref("i-1", "reel")).toBe("/content/plan/realise/i-1?format=reel");
  });
});

describe("прогон «как Глеб» 12.12: шероховатости экрана «Реализовать»", () => {
  async function screen(id: string, format?: string) {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { default: Page } = await import("@/app/(app)/content/plan/realise/[id]/page");
    box.s = owner;
    return renderToStaticMarkup(await Page({ params: Promise.resolve({ id }), searchParams: Promise.resolve(format ? { format } : {}) }));
  }
  it("каждая стадия сборки — свои слова: «plaques» (78–99 %) — плашки, не «Читаю видео и беру кадры»", async () => {
    const P = await import("@/lib/content/d/realise-pure");
    const { t } = await import("@/i18n");
    const stages = ["prepare", "speech", "choose", "render", "save", "plaques"] as const;
    const keys = stages.map((stage) => P.realiseStageKey({ kind: "reel", stage }));
    expect(keys).toEqual(stages.map((x) => `montage.start.wp1.stage.${x}`));
    expect(new Set(keys.map((k) => t(k))).size).toBe(stages.length); // six different texts, every one translated
    for (const k of keys) expect(t(k)).not.toBe(k);
    expect(t(P.realiseStageKey({ kind: "reel", stage: "plaques" }))).toBe(t("montage.start.wp1.stage.plaques"));
    expect(t(P.realiseStageKey({ kind: "reel", stage: "plaques" }))).not.toBe(t("montage.start.wp1.stage.prepare"));
    expect(P.realiseStageKey({ kind: "carousel", stage: "images" })).toBe("content.realise.phase.images");
    expect(P.realiseStageKey({ kind: "carousel", stage: null })).toBe("content.realise.phase.compose");
    // the server's own list of stages: every one is mapped (a new stage would fail here, not say «Читаю видео…»)
    const fm = readFileSync("src/lib/video-editor/from-materials.ts", "utf8");
    const declared = /export type Stage = ([^;]+);/u.exec(fm)![1]!.match(/"(\w+)"/gu)!.map((x) => x.slice(1, -1));
    for (const st of declared) expect(P.realiseStageKey({ kind: "reel", stage: st })).toBe(`montage.start.wp1.stage.${st}`);
  });
  it("Reels: «Язык видео» рядом с «Язык титров», по умолчанию язык идеи; уходит в сборку как speechLanguage", async () => {
    const i = await idea({ format: "reel" });
    await video();
    const html = await screen(i.id, "reel");
    expect(html).toContain('data-testid="realise-speech-lang"');
    // round 2: untouched «Язык видео» is «Авто» (the language heard in the clips; the idea's ru goes to the build as the fallback)
    expect(html).toMatch(/aria-checked="true"[^>]*data-testid="realise-speech-auto"/u);
    expect(html).toMatch(/aria-checked="false"[^>]*data-testid="realise-speech-ru"/u);
    expect(html).toContain('data-testid="realise-langs-hint"');
    expect(html).toContain("Язык видео");
    expect(html).toContain("Язык титров");
    const carousel = await screen(i.id, "carousel");
    expect(carousel).not.toContain('data-testid="realise-speech-lang"');
    const src = readFileSync("src/app/(app)/content/plan/realise/[id]/realise-screen.tsx", "utf8");
    expect(src).toMatch(/speechLanguage: speech/u);
    const P = await import("@/lib/content/d/realise-pure");
    expect(P.readRealiseDraft(JSON.stringify({ format: "reel", request: "x", language: "lv", photos: [], videos: [], main: null, edited: false, speech: "ru" }))?.speech).toBe("ru");
    expect(P.readRealiseDraft(JSON.stringify({ format: "reel", request: "x", language: "lv", photos: [], videos: [], main: null, edited: false }))?.speech).toBeNull();
  });
  it("карусель: фото подобраны по идее (по описанию материала), как видео в Reels — «Подобрано по идее. Можно поменять.»", async () => {
    const i = await idea({ format: "carousel" });
    const fit = await photo(), other = await photo();
    await D().update(S().assets).set({ description: "Холодная купель во дворе, пар над водой" }).where(eq(S().assets.id, fit));
    await D().update(S().assets).set({ description: "Маркиза над террасой кафе" }).where(eq(S().assets.id, other));
    const html = await screen(i.id);
    expect(html).toContain('data-testid="realise-picked-photos"');
    expect(html).toContain("Подобрано по идее. Можно поменять.");
    expect((html.match(/aria-pressed="true"[^>]*data-testid="realise-photo"/gu) ?? []).length).toBe(1);
    const P = await import("@/lib/content/d/realise-pure");
    const photos = [{ assetId: "a", text: "маркиза", safe: true }, { assetId: "b", text: "купель зимой", safe: true }, { assetId: "c", text: "сауна и купель", safe: false }];
    expect(P.suggestRealisePhotos({ planPick: [], photos, topic: "Холодная купель после сауны" })).toEqual(["b"]);
    expect(P.suggestRealisePhotos({ planPick: ["a", "zzz"], photos, topic: "купель" })).toEqual(["a"]); // the plan's own pick wins
    expect(P.suggestRealisePhotos({ planPick: [], photos, topic: "бухгалтерия" })).toEqual([]); // nothing in common: none
  });
  it("пост карусели из «Реализовать» ведёт назад в План («← План»), не в Календарь", async () => {
    const P = await import("@/lib/content/d/realise-pure");
    const { returnLabel, safeReturnTo } = await import("@/lib/ui/return-to");
    const { t } = await import("@/i18n");
    const st = P.realiseStateOf({ ideaId: "i-1", ideaFormat: "carousel", postId: "p", rec: null, post: { id: "p", status: "ready" } });
    expect(st.openHref).toBe(`/content/posts/p?returnTo=${encodeURIComponent("/content/plan?idea=i-1")}`);
    const back = safeReturnTo(new URL(st.openHref!, "http://x").searchParams.get("returnTo"));
    expect(back).toBe("/content/plan?idea=i-1");
    expect(returnLabel(back!)).toBe(t("content.postPage.plan"));
    // the real flow: «Сделать» on a scheduled idea → the post opens with its way back to the plan
    const i = await idea();
    const made = await R.realiseIdea(owner, i.id, { format: "carousel", request: "Карусель про купель" });
    expect(made.openHref).toBe(`/content/posts/${made.postId}?returnTo=${encodeURIComponent(`/content/plan?idea=${i.id}`)}`);
    const { default: PostPage } = await import("@/app/(app)/content/posts/[id]/page");
    const { renderToStaticMarkup } = await import("react-dom/server");
    box.s = owner;
    const html = renderToStaticMarkup(await PostPage({ params: Promise.resolve({ id: made.postId! }), searchParams: Promise.resolve({ returnTo: `/content/plan?idea=${i.id}` }) }));
    expect(html).toMatch(/data-testid="back-link"[^>]*>← План</u);
  });
});


describe("«Сделать» 12.12 (2): текст без машинных указаний, видео без дублей", () => {
  it("человеческий бриф не содержит служебных строк, они добавляются на сервере", async () => {
    const { richIdeaBrief, ideaMachineLines } = await import("@/lib/content/d/pure");
    const idea = { title: "Ziemas atjaunošanās", hook: "Aukstums, kas dziedē", cta: "Pieraksties", format: "reel" as const, details: { language: "lv", angle: "Sals", caption_draft: "Teksts", format_plan: { reel: [{ sec: 0, shot: "kadrs", onscreen: "teksts" }] } } };
    const human = richIdeaBrief(idea, { language: "ru", cta: "Запишись", human: true });
    for (const bad of ["Смысл крючка", "написать заново", "Язык поста", "Не выдумывай", "ВЕСЬ текст", "другом языке"]) expect(human).not.toContain(bad);
    expect(human).toContain("Крючок (");
    expect(human).toContain("Aukstums, kas dziedē");
    const machine = ideaMachineLines(idea, { language: "ru" });
    expect(machine).toContain("Язык поста: русский");
    expect(machine).toContain("ВЕСЬ текст");
    expect(ideaMachineLines(idea, { language: "lv" })).not.toContain("ВЕСЬ текст");
    expect(richIdeaBrief({ title: "Тема", format: "post" }, { human: true })).not.toContain("выдумывай");
  });

  it("старый текст очищается так же; сервер добавляет строки и не обрезает их", async () => {
    const P = await import("@/lib/content/d/realise-pure");
    const old = "Тема: X.\nСмысл крючка (написать заново на нужном языке, не копировать): Привет\nТема и крючок выше записаны на другом языке (латышский (с диакритикой)): передай смысл, а ВЕСЬ текст пиши только на языке «русский», без слов другого языка.\nЯзык поста: русский. Не выдумывай цены, сроки и обещания.";
    expect(P.humanRequestText(old)).toBe("Тема: X.\nКрючок: Привет");
    expect(P.humanRequestText("Тема: Y. Привет. Не выдумывай цены и обещания.")).toBe("Тема: Y. Привет.");
    expect(P.humanRequestText("Tēma: Y.\nIeraksta valoda: latviešu. Neizdomā cenas, termiņus un solījumus.")).toBe("Tēma: Y.");
    const raw = JSON.stringify({ format: "reel", request: old, language: "ru", photos: [], videos: [], main: null, edited: true });
    expect(P.readRealiseDraft(raw)?.request).toBe("Тема: X.\nКрючок: Привет");
    const sent = P.withMachineLines("а".repeat(100), "MACHINE", 50);
    expect(sent.length).toBeLessThanOrEqual(50);
    expect(sent.endsWith("MACHINE")).toBe(true);
  });

  it("предвыбор видео: копия того же ролика не берётся, 4+ минуты не b-roll", async () => {
    const P = await import("@/lib/content/d/realise-pure");
    const orig = { id: "img", durationSec: 259, bytes: 1_100_000_000, width: 1080, height: 1920 };
    const copy = { id: "vid", durationSec: 259.3, bytes: 51_000_000, width: 1080, height: 1920 };
    const other = { id: "b1", durationSec: 20, bytes: 9_000_000, width: 1080, height: 1920 };
    expect(P.suggestRealiseVideos([orig, copy, other])).toEqual(["img", "b1"]);
    expect(P.suggestRealiseVideos([copy, orig, other])).toEqual(["img", "b1"]);
    // same sha = same file whatever the numbers
    expect(P.suggestRealiseVideos([{ ...other, sha: "aa" }, { ...other, id: "b2", durationSec: 31, sha: "aa", bytes: 1 }])).toEqual(["b1"]);
    // other aspect or other duration is a different video
    expect(P.suggestRealiseVideos([other, { ...other, id: "w", width: 1920, height: 1080 }, { ...other, id: "d", durationSec: 21 }])).toEqual(["b1", "w", "d"]);
    // a second long video is not b-roll; the main (talking) one may be long
    const long2 = { id: "l2", durationSec: 250, bytes: 5, width: 1080, height: 1920 };
    expect(P.suggestRealiseVideos([orig, long2, other])).toEqual(["img", "b1"]);
    expect(P.suggestRealiseVideos([other, long2])).toEqual(["b1", "l2"]);
  });
});
