/**
 * WP-3 (audit 09.12): the person's input is never overwritten — idea → brief (P0-1), tone preset → «Тон» (P0-2), the studio pick
 * per brand and only of offered materials (P1-8), the phase of a post being written (P2-18), and the post screen's montage
 * choices / redo guard (P2-3, P1-11). Pure functions and static markup, no network.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, replace() {}, refresh() {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));
vi.mock("next/link", () => ({ default: ({ href, children, ...r }: { href: string; children: React.ReactNode }) => <a href={href} {...r}>{children}</a> }));

let K: typeof import("@/lib/content/keep-input");
let P: typeof import("@/lib/content/post-progress");
let E: typeof import("@/app/(app)/content/posts/[id]/editor");
let KV: typeof import("@/app/(app)/content/knowledge/knowledge-view");
beforeAll(async () => {
  K = await import("@/lib/content/keep-input");
  P = await import("@/lib/content/post-progress");
  E = await import("@/app/(app)/content/posts/[id]/editor");
  KV = await import("@/app/(app)/content/knowledge/knowledge-view");
});

describe("P0-1: an idea click never replaces the person's brief", () => {
  const idea = "Сауна зимой. Первая строка: холодно? Призыв: запишитесь";
  it("empty brief → the idea", () => expect(K.briefWithIdea("  ", idea, null)).toEqual({ brief: idea, mode: "filled" }));
  it("his own text stays, the idea goes below it", () => {
    const r = K.briefWithIdea("Мой текст про акцию до пятницы", idea, null);
    expect(r.mode).toBe("appended");
    expect(r.brief.startsWith("Мой текст про акцию до пятницы")).toBe(true);
    expect(r.brief.endsWith(idea)).toBe(true);
  });
  it("a text an earlier idea put there (not edited) may give way to the new idea", () => {
    expect(K.briefWithIdea("Старая идея", idea, "Старая идея")).toEqual({ brief: idea, mode: "replaced-auto" });
    // the same idea text, but he edited it → it is his now
    expect(K.briefWithIdea("Старая идея + моё", idea, "Старая идея").mode).toBe("appended");
  });
  it("the same idea twice is not added twice", () => {
    const once = K.briefWithIdea("Моё", idea, null).brief;
    expect(K.briefWithIdea(once, idea, null)).toEqual({ brief: once, mode: "same" });
  });
  it("the format follows the idea only while he has not picked one", () => {
    expect(K.formatAfterIdea("story", "carousel", false)).toBe("carousel");
    expect(K.formatAfterIdea("story", "carousel", true)).toBe("story");
  });
});

describe("P0-2: a tone preset is added to «Тон», never put in its place", () => {
  it("empty → the preset; his text → kept + preset on a new line; twice → once", () => {
    expect(K.addToText("", "Спокойно, без восклицаний")).toBe("Спокойно, без восклицаний");
    expect(K.addToText("Говорим на «ты»", "Спокойно")).toBe("Говорим на «ты»\nСпокойно");
    expect(K.addToText("Говорим на «ты»\nСпокойно", "Спокойно")).toBe("Говорим на «ты»\nСпокойно");
  });
  it("the knowledge screen shows the presets as «+ …» additions", () => {
    const html = renderToStaticMarkup(<KV.KnowledgeView canWrite business="polar" businesses={["polar", "homestory"]}
      kit={{ name: "Polar", handle: "", address: "", websiteUrl: null, bookingUrl: "", palette: [], logoAssetId: null, tone: "Мой тон", rules: [], forbiddenClaims: "", about: "", hashtags: [] }}
      readiness={{ ready: true, done: 1, required: 1, items: [] }} tones={[{ id: "calm", label: "Спокойный", text: "Спокойно" }]} sources={[]} items={[]}
      counts={{ candidate: 0, active: 0, hidden: 0, gone: 0, activePriced: 0 }} logos={[]} />);
    expect(html).toContain("+ Спокойный");
    expect(html).toContain("Мой тон");
    expect(html).not.toContain('data-testid="kit-dirty"');
  });
});

describe("P1-8: the studio pick is per brand and only of offered materials", () => {
  it("keys are per brand", () => { expect(K.pickKey("polar")).not.toBe(K.pickKey("homestory")); });
  it("ids of the other brand or gone are dropped, order kept, no duplicates", () => {
    const visible = new Set(["a", "b", "c"]);
    expect(K.restorePick(JSON.stringify(["c", "x", "a", "c"]), visible)).toEqual(["c", "a"]);
    expect(K.restorePick("not json", visible)).toEqual([]);
    expect(K.restorePick(null, visible)).toEqual([]);
  });
  it("a material is offered for its own brand and «Общее» only", () => {
    expect(K.ofBusiness({ business: "polar" }, "polar")).toBe(true);
    expect(K.ofBusiness({ business: null }, "homestory")).toBe(true);
    expect(K.ofBusiness({ business: "polar" }, "homestory")).toBe(false);
  });
  it("brief draft and last brand read safely", () => {
    expect(K.readBriefDraft(JSON.stringify({ brief: "x", ideaId: "i" }))).toEqual({ brief: "x", ideaId: "i", src: null });
    expect(K.readBriefDraft(JSON.stringify({ brief: "  " }))).toBeNull();
    expect(K.readBiz("homestory")).toBe("homestory");
    expect(K.readBiz("all")).toBeNull();
  });
});

describe("F2/F4: the tab's draft comes back on reload, never over a new request", () => {
  const d = (src: string | null) => ({ brief: "моя правка", ideaId: null, src });
  const o = { initialBrief: "", idea: false, proposal: false, handoff: false, handoffKey: null as string | null };
  it("ordinary visit: restored when the link brings no brief", () => {
    expect(K.mayRestoreDraft(d(null), o)).toBe(true);
    expect(K.mayRestoreDraft(d(null), { ...o, initialBrief: "из ссылки" })).toBe(false);
    expect(K.mayRestoreDraft(d(null), { ...o, idea: true })).toBe(false);
    expect(K.mayRestoreDraft(null, o)).toBe(false);
  });
  it("home hand-off: only the draft of the same request (reload keeps his edits; a new request is not replaced)", () => {
    expect(K.mayRestoreDraft(d("req-1"), { ...o, handoff: true, handoffKey: "req-1" })).toBe(true);
    expect(K.mayRestoreDraft(d("req-1"), { ...o, handoff: true, handoffKey: "req-2" })).toBe(false);
    expect(K.mayRestoreDraft(d(null), { ...o, handoff: true, handoffKey: null })).toBe(false);
  });
});

describe("P2-18: a post being written shows step and percent", () => {
  it("text first, then the build after «generated»", () => {
    expect(P.postBuildPhase([{ type: "created" }])).toMatchObject({ step: 1, phase: "text", percent: 25 });
    expect(P.postBuildPhase([{ type: "generated" }, { type: "created" }])).toMatchObject({ step: 2, phase: "build", percent: 70 });
    // a redo: the newest event is the old «rendered» → writing again
    expect(P.postBuildPhase([{ type: "rendered" }, { type: "generated" }])).toMatchObject({ step: 1 });
  });
});

describe("post screen (P2-3, P1-11, P2-18)", () => {
  const base = { id: "p1", business: "polar" as const, status: "ready", updatedAt: "2026-12-09T10:00:00Z", language: "ru", caption: "Подпись", hashtags: [], frames: [], brief: "", pillar: null };
  const render = (post: Partial<typeof base> & { format: "story" | "post" | "carousel" | "reel"; videoOptions: Parameters<typeof E.PostEditor>[0]["post"]["videoOptions"] }, events: { type: string }[] = []) =>
    renderToStaticMarkup(<E.PostEditor post={{ ...base, ...post }} outputs={[]} cover={null} sources={[]} templates={[]} insights={[]} aiReady canApprove
      events={events.map((e, i) => ({ id: String(i), type: e.type, message: "", actor: "system", at: "" }))} />);
  it("«Нужен монтаж»: two explained buttons, no third way into the montage, publishing says why it waits", () => {
    const html = render({ format: "reel", videoOptions: { removeSilence: true, maxDurationSec: 90, captions: false, endCard: false, needsMontage: true } });
    expect(html).toContain('data-testid="needs-montage"');
    expect(html).toContain('data-testid="post-montage"');
    expect(html).toContain('data-testid="post-captions-only"');
    expect(html).toContain('data-testid="montage-choices"');
    expect(html).toContain('data-testid="publish-after-montage"');
    expect(html).not.toContain('data-testid="montage-card"');
  });
  it("after the montage: the one «Открыть монтаж и версии» card", () => {
    const html = render({ format: "reel", videoOptions: { removeSilence: true, maxDurationSec: 90, captions: false, endCard: false } });
    expect(html).not.toContain('data-testid="needs-montage"');
    expect(html).toContain('data-testid="montage-card"');
  });
  it("«Переделать» is off while the request is empty", () => {
    const html = render({ format: "post", videoOptions: null });
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-testid="redo"/u);
  });
  it("writing: step and percent on the preview", () => {
    const html = render({ format: "post", status: "generating", videoOptions: null }, [{ type: "generated" }]);
    expect(html).toContain('data-testid="post-phase"');
    expect(html).toContain("70%");
  });
});
