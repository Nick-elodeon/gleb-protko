/** Package C: slide ratings → design lessons → «Решения» (`content.lesson`) → next briefs of THIS brand only. Plus rights and scope of the editor API. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import sharp from "sharp";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture, promptText } from "./ai-setup";

useTestEnv();
process.env.STORAGE_LOCAL_DIR = "/tmp/w5cc-test-storage";
vi.mock("@/lib/queue", () => ({ Q: { generateCarousel: "generate-carousel", crawlCatalog: "crawl-catalog", publishPost: "publish-post" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db"), client: typeof import("@/lib/ai/client"), gem: typeof import("@/lib/ai/gemini-client"), envm: typeof import("@/lib/env");
let sig: typeof import("@/lib/content/editor/signals"), blank: typeof import("@/lib/content/editor/blank"), comp: typeof import("@/lib/content/carousel/composer"), pipe: typeof import("@/lib/content/carousel/pipeline");
let appr: typeof import("@/lib/approvals"), flags: typeof import("@/lib/auth/flags");
const D = () => dbm.db();
const S = () => dbm.schema;
let ownerId = "";
const actor = () => ({ kind: "user" as const, id: ownerId });
const out = () => ({ language: "ru", artDirection: "Тёплый вечерний свет, спокойные тона", caption: "Простые идеи для уютного вечера дома. Подберём освещение под вашу комнату.",
  slides: [{ role: "hook", headline: "Тёплый вечер дома", body: "Как создать уют", kicker: "", accent: "", cta: "", visual: "typographic", visualPrompt: "Фон", sourceUrl: "", imageUrl: "", claims: [] }] });

beforeAll(async () => {
  dbm = await import("@/lib/db"); client = await import("@/lib/ai/client"); gem = await import("@/lib/ai/gemini-client"); envm = await import("@/lib/env");
  sig = await import("@/lib/content/editor/signals"); blank = await import("@/lib/content/editor/blank"); comp = await import("@/lib/content/carousel/composer"); pipe = await import("@/lib/content/carousel/pipeline");
  appr = await import("@/lib/approvals"); flags = await import("@/lib/auth/flags");
});
afterAll(async () => { client.setFixtureClient(null); gem.setGeminiFixture(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; delete process.env.GEMINI_API_KEY; envm.resetEnvCache();
  await resetAiDb();
  await D().execute(sql`truncate brand_photos`);
  const [o] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }).returning();
  ownerId = o!.id;
  await flags.setFeatureFlag("content.editor", true); await flags.setFeatureFlag("content.shared_lessons", false); flags.clearFeatureFlagCache();
});
const post = (b: "polar" | "homestory") => blank.createBlankCarousel({ business: b, slides: 2, language: "ru", userId: ownerId }).then((r) => r.postId);
const pending = async () => D().select().from(S().approvals).where(eq(S().approvals.kind, "content.lesson"));
async function rateBad(postId: string, n: number, reasons: string[] = ["hard-to-read"]) {
  for (let i = 0; i < n; i++) {
    const [u] = await D().insert(S().users).values({ email: `u${Math.random()}@t.l`, name: "Н", passwordHash: "x", role: "staff", job: "smm" }).returning();
    await sig.rateSlide(postId, { slide: 1, sentiment: "bad", reasons }, { kind: "user", id: u!.id });
  }
}

describe("ratings → lesson candidate → «Решения»", () => {
  it("fewer than 3 similar signals: nothing; the 3rd writes ONE candidate and ONE pending card; more signals do not repeat it", async () => {
    const p = await post("polar");
    await rateBad(p, 2);
    expect((await D().select().from(S().designLessons)).length).toBe(0);
    await rateBad(p, 1);
    const ls = await D().select().from(S().designLessons);
    expect(ls.length).toBe(1);
    expect(ls[0]).toMatchObject({ business: "polar", area: "design", status: "candidate", scope: "brand", signalCount: 3 });
    const ap = await pending();
    expect(ap.length).toBe(1); expect(ap[0]).toMatchObject({ status: "pending", entityType: "design_lesson", entityId: ls[0]!.id, business: "polar" });
    await rateBad(p, 2);
    expect((await D().select().from(S().designLessons)).length).toBe(1); expect((await pending()).length).toBe(1);
  });
  it("the same person rating the same slide twice counts once; 👍 and different reasons are separate", async () => {
    const p = await post("polar");
    for (let i = 0; i < 5; i++) await sig.rateSlide(p, { slide: 1, sentiment: "bad", reasons: ["dull"] }, actor());
    expect((await D().select().from(S().designLessons)).length).toBe(0);
    await rateBad(p, 2, ["overlap"]); await rateBad(p, 2, ["dull"]);
    expect((await D().select().from(S().designLessons)).length).toBe(1);   // dull: 1 (owner) + 2 = 3
    await sig.rateSlide(p, { slide: 2, sentiment: "good" }, actor());
    expect((await sig.ratingsOf(p, 1, null)).some((r) => r.sentiment === "good")).toBe(true);
  });
  it("a lesson goes live only after the owner approves; a rejected one is archived and never proposed again", async () => {
    const p = await post("polar");
    await rateBad(p, 3);
    const [l] = await D().select().from(S().designLessons);
    expect((await comp.loadBrief({ postId: p })).lessons).toEqual([]);                    // candidate: not in any brief
    const [ap] = await pending();
    await appr.decide({ userId: ownerId }, ap!.id, "reject");
    await rateBad(p, 3);
    expect((await sig.lessonsOf("polar")).length).toBe(0);
    expect((await D().select().from(S().designLessons).where(eq(S().designLessons.id, l!.id)))[0]!.status).toBe("archived");
    expect((await D().select().from(S().designLessons)).length).toBe(1);                   // not re-proposed
    expect((await pending()).filter((a) => a.status === "pending").length).toBe(0);
  });
  it("approved lesson of brand A goes into the next briefs of A and NOT into B (shared lessons are off)", async () => {
    const pa = await post("polar"), pb = await post("homestory");
    await rateBad(pa, 3, ["too-much-text"]);
    const [ap] = await pending();
    const r = await appr.decide({ userId: ownerId }, ap!.id, "approve");
    expect(r.outcome).toBe("approved");
    const [l] = await D().select().from(S().designLessons);
    expect(l!.status).toBe("active");
    const a = await comp.loadBrief({ postId: pa }), b = await comp.loadBrief({ postId: pb });
    expect(a.lessons.map((x) => x.rule).join(" ")).toMatch(/Меньше текста/);
    expect(b.lessons).toEqual([]);
    // what the model actually sees in the composer prompt
    const fa = fixture(() => out()), fb = fixture(() => out());
    client.setFixtureClient(fa.client as never);
    const na = await pipe.createCarouselPost({ business: "polar", request: "Карусель про вечер дома", language: "ru", userId: ownerId }); await pipe.generateCarousel(na.id, actor());
    client.setFixtureClient(fb.client as never);
    const nb = await pipe.createCarouselPost({ business: "homestory", request: "Карусель про вечер дома", language: "ru", userId: ownerId }); await pipe.generateCarousel(nb.id, actor());
    expect(promptText(fa.calls[0]!)).toMatch(/Меньше текста на слайде/);
    expect(promptText(fb.calls[0]!)).not.toMatch(/Меньше текста на слайде/);
    // sharing: both flags AND both brands' switch are needed, and only `scope = shared` lessons cross over
    await flags.setFeatureFlag("content.shared_lessons", true); flags.clearFeatureFlagCache();
    await D().update(S().brand).set({ shareDesign: true });
    expect((await comp.loadBrief({ postId: pb })).lessons).toEqual([]);                    // a brand lesson never becomes shared
  });
  it("the post carries the lessons that were applied (shown on the review screen)", async () => {
    const pa = await post("polar");
    await rateBad(pa, 3, ["wrong-colours"]);
    const [ap] = await pending(); await appr.decide({ userId: ownerId }, ap!.id, "approve");
    client.setFixtureClient(fixture(() => out()).client as never);
    const n = await pipe.createCarouselPost({ business: "polar", request: "Карусель про вечер", language: "ru", userId: ownerId }); await pipe.generateCarousel(n.id, actor());
    const [row] = await D().select().from(S().posts).where(eq(S().posts.id, n.id));
    expect(JSON.stringify(row!.lessonSnapshot)).toMatch(/цветов бренда/);
    const { loadEditorView } = await import("@/lib/content/editor/view");
    const v = await loadEditorView(n.id, { userId: ownerId, role: "owner", businesses: ["polar", "homestory"] } as never);
    expect(v!.appliedLessons.length).toBe(1);
  });
  it("editor tweaks: 3 headline size-downs → a candidate with a layout preference; approving writes titleScale to the brand and new slides use it", async () => {
    const { setElement } = await import("@/lib/content/editor/layout-ops");
    const ed = await import("@/lib/content/editor/edit");
    for (let i = 0; i < 3; i++) {
      const p = await post("polar");
      const l = (await ed.editorState(p))!.layers[0]!.layout;
      await ed.saveLayers(p, [{ slide: 1, layout: setElement(l, "headline", { fontSize: 60 }) }], actor());
    }
    const [l] = await D().select().from(S().designLessons);
    expect(l!.evidence).toMatchObject({ pref: { titleScale: 0.9 } });
    // the same brand before the preference (each brand has its own style pack and sizes)
    const base = await post("polar");
    const h1 = (await (await import("@/lib/content/editor/edit")).editorState(base))!.layers[0]!.layout.elements.find((e) => e.id === "headline") as { fontSize: number };
    const [ap] = await pending(); await appr.decide({ userId: ownerId }, ap!.id, "approve");
    expect((await D().select().from(S().brand).where(eq(S().brand.id, 1)))[0]!.typography).toMatchObject({ titleScale: 0.9 });
    const q = await post("polar");
    const h0 = (await (await import("@/lib/content/editor/edit")).editorState(q))!.layers[0]!.layout.elements.find((e) => e.id === "headline") as { fontSize: number };
    expect(h0.fontSize).toBeLessThan(h1.fontSize);
    // archiving the lesson removes the preference
    await sig.archiveLesson(l!.id, "polar", actor());
    expect((await D().select().from(S().brand).where(eq(S().brand.id, 1)))[0]!.typography).not.toHaveProperty("titleScale");
  });
  it("approval and a request for changes are signals too", async () => {
    const p = await post("polar");
    await sig.recordApproval(p, ownerId); await sig.recordApproval(p, ownerId);
    await sig.recordRevision(p, 1, "сделай проще", ownerId);
    const rows = await D().select().from(S().postSlideSignals).where(eq(S().postSlideSignals.postId, p));
    expect(rows.map((r) => `${r.kind}:${r.score}`).sort()).toEqual(["approve:1", "revise:-1"]);
  });
});
