/**
 * Language behaviour of the content path, as in Social Assist (07.12 owner decision):
 *  - a post / carousel / Reels made from an idea can be written in a language chosen at that moment (default = the idea's own language);
 *    a Russian idea made as Latvian gives fully Latvian text: the idea's Russian caption, slides and CTA never reach the writer
 *  - the plan itself has ONE language (see tests/sa-plan-db.test.ts for the run, the Threads week and the rotation)
 * Fixture model only, private test DB.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture } from "./ai-setup";
import { cyrillicWords, postTexts } from "@/lib/content/language-guard";
import { richIdeaBrief } from "@/lib/content/d/pure";
import { ideaLanguageOf, resolvePlanLanguage } from "@/lib/content/d/plan-language";

useTestEnv();
const written = vi.fn();
vi.mock("@/lib/content/d/threads-week", async (orig) => {
  const m = await orig<typeof import("@/lib/content/d/threads-week")>();
  return { ...m, writeThreadsWeek: async (...a: Parameters<typeof m.writeThreadsWeek>) => { written(...a); const slot = a[1].slots[0]!; return { posts: [{ slot: slot.key, kind: slot.kind, hook: "Rīts pie ūdens", text: a[1].language === "lv" ? "Rīts pie ūdens: tvaiks un klusums." : "Утро у воды", topicTag: "pirts", pollOptions: null, photoBrief: null, replyIdea: null }], rejected: [] }; } };
});
const enqueue = vi.fn(async (..._a: unknown[]) => "job");
vi.mock("@/lib/queue", () => ({ Q: { generatePost: "generate-post", generateCarousel: "generate-carousel", renderPost: "render-post" }, enqueue: (...a: unknown[]) => enqueue(...a), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let client: typeof import("@/lib/ai/client");
let envm: typeof import("@/lib/env");
const D = () => dbm.db();
const S = () => dbm.schema;
type Sess = import("@/lib/auth").Session;
let owner: Sess;

beforeAll(async () => {
  dbm = await import("@/lib/db"); client = await import("@/lib/ai/client"); envm = await import("@/lib/env");
  await import("@/lib/content/d/agents");
  await import("@/lib/content/kinds");
});
afterAll(async () => { client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; envm.resetEnvCache();
  await resetAiDb();
  enqueue.mockClear();
  const [o] = await D().insert(S().users).values({ email: "o@t.l", name: "o", passwordHash: "x", role: "owner", job: "owner" as never }).returning();
  owner = { userId: o.id, role: "owner", name: "T", job: "owner" as never, businesses: ["polar", "homestory"], flags: { finance: false, health: false, export: false, approve: true }, approveLimitCents: null, features: {} } as Sess;
  client.setFixtureClient(null);
});

const RU_IDEA = {
  title: "Пар над купелью в снежное утро", hook: "Как пахнет утро у воды", format: "post" as const,
  details: {
    language: "ru", angle: "Рассвет и тишина", caption_draft: "Тихое утро у воды: пар, дыхание, тишина.",
    format_plan: { slides: [{ n: 1, role: "hook", headline: "Утро у воды", body: "Пар над купелью" }], story: [{ frame: 1, text: "Утро у воды", sticker: "опрос" }] },
    cta_type: "book",
  },
};

describe("the brief of a post made from an idea", () => {
  it("another language than the idea's: only the topic goes on, none of the idea's texts or its CTA; the target CTA stands", () => {
    const own = richIdeaBrief({ ...RU_IDEA, cta: "Записаться на сеанс", format: "carousel" }, {});
    expect(own).toMatch(/Тихое утро у воды/);
    expect(own).toMatch(/Язык поста: русский/);
    const lv = richIdeaBrief({ ...RU_IDEA, cta: "Записаться на сеанс", format: "carousel" }, { language: "lv", cta: "Piesakies seansam" });
    expect(lv).not.toMatch(/Тихое утро|Утро у воды|Рассвет|Записаться|опрос/);
    expect(lv).toMatch(/Piesakies seansam/);
    expect(lv).toMatch(/Язык поста: латышский/);
    expect(lv).toMatch(/ВЕСЬ текст/);
    // no CTA of the target language in the brand: no CTA line at all (the Russian one must not stand in)
    expect(richIdeaBrief({ ...RU_IDEA, cta: "Записаться", format: "post" }, { language: "en", cta: "" })).not.toMatch(/Записаться|Призыв/);
  });

  it("the SA carousel brief (title, hook, audience, emotion, CTA) loses the Russian audience, emotion and CTA when the language is switched", () => {
    const d = { generator: "sa_two_step", language: "ru", audience: "Горожане", emotion: "Спокойствие" };
    const own = richIdeaBrief({ title: "Пар", hook: "Утро", cta: "Записаться", format: "carousel", details: d });
    expect(own).toBe("Пар\n\nУтро\n\nГорожане\n\nСпокойствие\n\nЗаписаться");
    const lv = richIdeaBrief({ title: "Пар", hook: "Утро", cta: "Записаться", format: "carousel", details: d }, { language: "lv", cta: "Piesakies" });
    expect(lv).not.toMatch(/Горожане|Спокойствие|Записаться/);
    expect(lv).toMatch(/Piesakies/);
  });

  it("an idea in English keeps its own language label (it used to read «русский»)", () => {
    const en = richIdeaBrief({ title: "Steam", hook: "Morning", cta: "Book", format: "post", details: { language: "en", angle: "a", caption_draft: "Quiet morning" } });
    expect(en).toMatch(/Язык поста: английский/);
  });

  it("language of an idea: the stored one, else Cyrillic title = ru; the plan default is lv for a brand without a saved language", () => {
    expect(ideaLanguageOf({ language: "en" }, "Пар")).toBe("en");
    expect(ideaLanguageOf({}, "Пар над водой")).toBe("ru");
    expect(ideaLanguageOf(null, "Tvaiks")).toBe("lv");
    expect(resolvePlanLanguage(undefined, [])).toBe("lv");
  });
});

describe("draft from an idea: the language is chosen at that moment", () => {
  it("a Russian idea made as Latvian: the post is lv, its brief carries no Russian text, and the final texts have no Cyrillic (guard redo included)", async () => {
    const { createIdea, ideaToDraft } = await import("@/lib/content/d/ideas");
    const idea = await createIdea(owner, { ...RU_IDEA, business: "polar", cta: "Записаться на сеанс", date: "2026-12-10", time: "19:00" } as never);
    const r = await ideaToDraft(owner, idea.id, { autoGenerate: true, language: "lv" });
    expect(r.post.language).toBe("lv");
    expect(r.post.brief).not.toMatch(/Тихое утро|Рассвет|Записаться/);
    // the worker: the first answer of the model leaks a Russian word (the guard asks for ONE redo), the second is Latvian
    const posts = await import("@/lib/posts");
    const f = fixture((_p, n) => ({
      pillar: "experience", frames: [{ template: "post_quote", assetIndex: null, fields: { quote: n === 1 ? "Rīts pie ūdens, Заметка" : "Rīts pie ūdens" } }],
      caption: n === 1 ? "Klusais rīts — Заметка" : "Klusais rīts pie ūdens. Piesakies seansam.", hashtags: ["#pirts"],
    }));
    client.setFixtureClient(f.client);
    await posts.runGenerate(r.post.id).catch(() => undefined);
    const [post] = await D().select().from(S().posts).where(eq(S().posts.id, r.post.id));
    expect(f.calls.length).toBeGreaterThanOrEqual(2);
    // the model's prompt carried the target language and no text of the idea in the other language
    const prompt = JSON.stringify(f.calls[0]!.params.messages);
    expect(prompt).toMatch(/латышск/);
    expect(prompt).not.toMatch(/Тихое утро|Рассвет и тишина/);
    const finalTexts = postTexts({ caption: post.caption ?? "", hashtags: post.hashtags ?? [], frames: (post.frames ?? []) as never });
    expect(cyrillicWords("lv", finalTexts)).toEqual([]);
    expect(post.caption).toBe("Klusais rīts pie ūdens. Piesakies seansam.");
  });

  it("without a choice the post follows the idea's own language (auto drafts 72 h ahead use this path), English included", async () => {
    const { createIdea, draftFromIdea } = await import("@/lib/content/d/ideas");
    const en = await createIdea(owner, { title: "Steam at dawn", business: "polar", format: "post", hook: "Morning", date: "2026-12-10", time: "19:00", details: { language: "en", angle: "a", caption_draft: "Quiet morning" } } as never);
    expect((await draftFromIdea(en, owner.userId, { autoGenerate: true })).post.language).toBe("en");
    const ru = await createIdea(owner, { ...RU_IDEA, business: "polar", date: "2026-12-11", time: "19:00" } as never);
    expect((await draftFromIdea(ru, owner.userId, { autoGenerate: true })).post.language).toBe("ru");
  });

  it("a carousel from a Russian idea chosen as Latvian: the carousel request is Latvian-only and the post is lv", async () => {
    const { createIdea, ideaToDraft } = await import("@/lib/content/d/ideas");
    const idea = await createIdea(owner, { ...RU_IDEA, format: "carousel", business: "polar", cta: "Записаться", date: "2026-12-12", time: "18:00" } as never);
    const r = await ideaToDraft(owner, idea.id, { language: "lv" });
    const [post] = await D().select().from(S().posts).where(eq(S().posts.id, r.postId));
    expect(post.language).toBe("lv");
    expect(post.format).toBe("carousel");
    expect(post.brief ?? "").not.toMatch(/Утро у воды|Рассвет|Записаться/);
  });

  it("a plan caption of another language is never taken for a post (a Latvian SA caption for a Russian post, or the other way)", async () => {
    const posts = await import("@/lib/posts");
    const [i] = await D().insert(S().contentIdeas).values({ business: "polar", title: "T", format: "post", pillar: "experience", hook: "h", status: "planned", source: "plan", details: { generator: "sa_two_step", language: "lv", ie: { channels: [{ network: "instagram", format: "photo", text: "Rīts klubā." }] } } } as never).returning();
    expect(await posts.planCaptionOf(i!.id, "lv")).toBe("Rīts klubā.");
    expect(await posts.planCaptionOf(i!.id, "ru")).toBeNull();
    expect(await posts.planCaptionOf(i!.id)).toBe("Rīts klubā.");
  });
});

describe("Threads from an idea: the language is chosen too", () => {
  const mk = async (details: Record<string, unknown>) => (await D().insert(S().contentIdeas).values({ business: "polar", title: "Пар над купелью", format: "post", pillar: "experience", hook: "Как пахнет утро у воды", status: "planned", source: "plan", plannedAt: new Date("2026-12-10T17:00:00Z"), details } as never).returning())[0]!;

  it("no choice or the idea's own language: the idea's words, no model call; another language: a new post on the topic only, in that language", async () => {
    const { threadsFromIdea } = await import("@/lib/content/d/threads-from-idea");
    const own = await mk({ language: "ru" });
    const a = await threadsFromIdea(owner, own.id, new Date("2026-12-07T10:00:00Z"), { language: "ru" });
    expect(a.created).toBe(true);
    expect(written).not.toHaveBeenCalled();
    const idea = await mk({ language: "ru", ie: undefined });
    const b = await threadsFromIdea(owner, idea.id, new Date("2026-12-07T10:00:00Z"), { language: "lv" });
    expect(written).toHaveBeenCalledTimes(1);
    const input = written.mock.calls[0]![1] as { language: string; focus: string };
    expect(input.language).toBe("lv");
    expect(input.focus).toMatch(/латышский/);
    const [row] = await D().select().from(S().contentIdeas).where(eq(S().contentIdeas.id, b.id));
    const t = (row!.details as { threads: { text: string }; language: string });
    expect(t.language).toBe("lv");
    expect(cyrillicWords("lv", [t.threads.text, row!.title, row!.hook])).toEqual([]);
  });
});
