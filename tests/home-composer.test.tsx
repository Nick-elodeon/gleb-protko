/**
 * WP1 + WP10 (office/sa-ui-parity.md): the home composer on «Сегодня» as in Social Assist «Главная» (workspace-readiness.tsx) with the
 * «Добавьте к запросу» add-ons of SA create-prompt.tsx. Pure hand-off rules (Ctrl/⌘+Enter, brief > 200 → sessionStorage, autostart
 * thresholds, brief order of composeBrief / trendStarter) and the rendered regions and controls, without network.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, replace() {}, refresh() {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));
vi.mock("next/link", () => ({ default: ({ href, children, ...r }: { href: string; children: React.ReactNode }) => <a href={href} {...r}>{children}</a> }));

let B: typeof import("@/lib/content/home-brief");
let C: typeof import("@/components/today/content-home");
beforeAll(async () => { B = await import("@/lib/content/home-brief"); C = await import("@/components/today/content-home"); });

const CYR = /\p{Script=Cyrillic}/u;
let F: typeof import("@/app/(app)/content/studio/carousel-form");
beforeAll(async () => { F = await import("@/app/(app)/content/studio/carousel-form"); });

describe("hand-off rules (SA submit-shortcut, compose-brief, carousel-handoff)", () => {
  it("Ctrl/⌘+Enter submits; plain Enter, IME composition and key repeat do not", () => {
    expect(B.isSubmitShortcut({ key: "Enter", ctrlKey: true, metaKey: false, repeat: false })).toBe(true);
    expect(B.isSubmitShortcut({ key: "Enter", ctrlKey: false, metaKey: true, repeat: false })).toBe(true);
    expect(B.isSubmitShortcut({ key: "Enter", ctrlKey: false, metaKey: false, repeat: false })).toBe(false);
    expect(B.isSubmitShortcut({ key: "Enter", ctrlKey: true, metaKey: false, repeat: true })).toBe(false);
    expect(B.isSubmitShortcut({ key: "Enter", ctrlKey: true, metaKey: false, repeat: false, nativeEvent: { isComposing: true } })).toBe(false);
    const requestSubmit = vi.fn(), preventDefault = vi.fn();
    B.submitFormOnShortcut({ key: "Enter", ctrlKey: true, metaKey: false, repeat: false, nativeEvent: { isComposing: false }, preventDefault, currentTarget: { form: { requestSubmit } } } as never);
    expect(requestSubmit).toHaveBeenCalledTimes(1);
    expect(preventDefault).toHaveBeenCalledTimes(1);
  });

  it("composeBrief: occasion and trend lines first, the person's words last (SA order)", () => {
    expect(B.composeBrief({ occasion: " O ", trend: "T", text: " mine " })).toBe("O\nT\nmine");
    expect(B.composeBrief({ text: "only" })).toBe("only");
  });

  it("a Latvian request gets Latvian add-on lines only (one language per request, no Russian line reaches the writer)", () => {
    const lv = B.homeBrief({ lang: "lv", text: "Pirts rituāls", occasionStarter: "Ziemassvētki klubā: ", trend: { id: "1", kind: "video", title: "Cold plunge", url: "https://y.t/1" }, query: "pirts riga" });
    expect(lv.split("\n")).toHaveLength(4);
    expect(lv.endsWith("Pirts rituāls")).toBe(true);
    expect(CYR.test(lv)).toBe(false);
    expect(lv).toContain("Ideja pēc video");
    expect(lv).toContain("Karuselis par pieprasījumu “pirts riga”");
    // the same picks as a Russian request: SA's Russian templates, verbatim
    expect(B.trendStarter("ru", { id: "c", kind: "card", title: "Морж" })).toBe("Карусель по теме «Морж»: как эта тема связана с нашим брендом и чем полезна клиенту. Только проверенные факты. Угол: ");
    expect(B.trendStarter("en", { id: "m", kind: "manual", title: "Sauna hats", format: "hashtag" })).toBe("Trend of the week (hashtag): “Sauna hats”. How to use it for our brand without forcing it. Verified facts only. Angle: ");
    expect(B.trendStarter("lv", { id: "x", kind: "competitor", title: "Post", author: "rival", url: "https://i.g/p" })).toContain("@rival");
  });

  it("a brief over 200 characters travels through sessionStorage (briefRef), a short one in the address; autostart and origin go along", () => {
    const store = new Map<string, string>();
    const storage = { setItem: (k: string, v: string) => void store.set(k, v), getItem: (k: string) => store.get(k) ?? null };
    const long = "ā".repeat(B.BRIEF_URL_MAX + 1);
    const ref = B.stashBrief(storage, long)!;
    expect(ref).toMatch(/^[a-z0-9-]{8,64}$/u);
    expect(B.readStashedBrief(storage, ref)).toBe(long);
    expect(B.readStashedBrief(storage, "../evil")).toBe("");
    const href = B.studioHref({ business: "polar", language: "lv", brief: long, briefRef: ref, preset: "sale", assets: ["a", "b"], from: ["style", "best"], autostart: true });
    const q = new URL(href, "http://x").searchParams;
    expect(href.startsWith("/content/studio?")).toBe(true);
    expect(q.get("brief")).toBeNull();
    expect(q.get("briefRef")).toBe(ref);
    expect([q.get("format"), q.get("biz"), q.get("lang"), q.get("preset"), q.get("assets"), q.get("from"), q.get("autostart")]).toEqual(["carousel", "polar", "lv", "sale", "a,b", "style,best", "1"]);
    expect(q.get("design")).toBeNull(); // design and format travel as the studio's stored choice per business, as in SA
    const short = new URL(B.studioHref({ business: "homestory", language: "ru", brief: "Короткий", preset: "auto" }), "http://x").searchParams;
    expect(short.get("brief")).toBe("Короткий");
    expect(short.get("preset")).toBeNull();
    expect(short.get("autostart")).toBeNull();
  });

  it("autostart only for a brief of 12..4000 characters with the AI connected (SA shouldAutostart); the plan opens filled in, not started", () => {
    expect(B.shouldAutostart({ request: "x".repeat(11), aiReady: true })).toBe(false);
    expect(B.shouldAutostart({ request: "x".repeat(12), aiReady: true })).toBe(true);
    expect(B.shouldAutostart({ request: "x".repeat(12), aiReady: false })).toBe(false);
    expect(B.shouldAutostart({ request: "x".repeat(B.BRIEF_MAX + 1), aiReady: true })).toBe(false);
    const plan = new URL(B.planHref({ business: "homestory", language: "lv", goal: "  Divas nedēļas aizkaru sezonai " }), "http://x");
    expect(plan.pathname).toBe("/content/plan");
    expect(Object.fromEntries(plan.searchParams)).toEqual({ build: "1", biz: "homestory", lang: "lv", goal: "Divas nedēļas aizkaru sezonai" });
    expect(B.launchOrigin({ preset: "auto", occasion: true, trend: { id: "1", kind: "card", title: "t" }, trendFromNiche: true, query: "q", best: true })).toEqual(["occasion", "niche", "best"]);
  });

  it("starter chips: label in the interface language, text in the content language, five as in SA", () => {
    const s = B.ideaStarters("ru", "lv", "Polar");
    expect(s).toHaveLength(5);
    expect(s[0]!.label).toBe("3 причины выбрать Polar");
    expect(s[0]!.text).toContain("3 iemesli izvēlēties Polar");
    expect(s.every((x) => !CYR.test(x.text))).toBe(true);
  });
});

const props = (over: Partial<import("@/components/today/content-home").HomeComposerProps> = {}) => ({
  businesses: ["polar", "homestory"] as ("polar" | "homestory")[], scope: "polar" as const, languages: { polar: "lv" as const, homestory: "lv" as const },
  colors: { polar: ["#0B1F33", "#2FA8FF"] }, flags: { carousel: true, plan: true, library: true, trends: true }, aiReady: true, ...over,
});

describe("composer regions and controls (SA workspace-readiness + ai-composer)", () => {
  it("field, mode switch, photos, business, language, goal, design, format, submit with the shortcut, starters, «Идеи из трендов», add-ons", () => {
    const html = renderToStaticMarkup(<C.HomeComposer {...props()} />);
    expect(html).toContain('data-testid="home-composer"');
    expect(html).toMatch(/<textarea[^>]*maxLength="4000"/u);
    expect(html).toContain('role="radiogroup"');
    expect((html.match(/role="radio"/gu) ?? []).length).toBe(2);
    expect(html).toContain('accept="image/jpeg,image/png,image/webp"');
    expect(html).toContain("Для бизнеса"); // header scope = Polar: a label, not a control
    expect(html).not.toMatch(/<option value="homestory"/u);
    expect((html.match(/<option value="(lv|ru|en)"/gu) ?? []).length).toBe(3);
    expect((html.match(/<option value="(auto|sale|brand|education|inspiration|comparison|news)"/gu) ?? []).length).toBe(7);
    expect(html).toContain('data-testid="home-design-pill"'); // «Дизайн» → the studio's gallery
    expect(html).toContain("Как обычно у бренда");
    // «Формат»: all three formats of the studio (WP2), none disabled
    expect((html.match(/<option value="(4:5|1:1|9:16)"/gu) ?? []).length).toBe(3);
    expect(html).not.toMatch(/<option value="(1:1|9:16)" disabled/u);
    expect(html).toContain("Ctrl/⌘ + Enter — продолжить");
    expect(html).toContain("Дальше"); // round 4: «Открыть студию» was a word of the team, not of the client
    expect(html).toContain("3 причины выбрать Polar");
    expect(html).toContain("Идеи из трендов");
    expect(html).toContain("Добавьте к запросу (по желанию)");
    expect(html).toContain('role="tablist"');
    // «Повод» shows only when there are occasions, «Лучшие» when there are best posts: both come after mount
    expect(html).toContain('id="addon-tab-style"');
  });

  it("«Все» in the header: the business is a pick (one per request); without the plan flag there is no mode switch; without AI a note", () => {
    const html = renderToStaticMarkup(<C.HomeComposer {...props({ scope: "all", flags: { carousel: true, plan: false, library: false, trends: false }, aiReady: false })} />);
    expect(html).toMatch(/<option value="homestory"/u);
    expect(html).not.toContain('role="radiogroup"');
    expect(html).not.toContain("Идеи из трендов");
    expect(html).toContain("ИИ не подключён");
  });

  it("the board starts in «loading» with a status line and skeletons (SA DashboardWorkboard)", () => {
    const html = renderToStaticMarkup(<C.HomeBoard scope="polar" flags={{ library: true, queue: true, plan: true }} />);
    expect(html).toContain('role="status"');
    expect(html).toContain("Загружаем рабочую сводку");
    expect(html).toContain("animate-pulse");
  });

  it("loaded board: four tiles with numbers that open filters, the week delta, date tiles and covers, «Назад» to «Сегодня» (SA Workboard + ActivityGrid)", () => {
    const item = (id: string, o: Record<string, unknown> = {}) => ({ id, business: "polar" as const, format: "carousel", title: `Post ${id}`, status: "scheduled", scheduledAt: "2026-12-09T10:00:00.000Z", updatedAt: "2026-12-07T10:00:00.000Z", coverUrl: null, ...o });
    const data = { reviewCount: 2, ideaCount: 7, scheduledCount: 3, published: { week: 5, prevWeek: 3 }, upcoming: [item("u1")], recent: [item("r1", { status: "pending_approval", coverUrl: "/api/files/out/a.jpg" })] };
    const links = { review: "/content/library?status=pending_approval", ideas: "/content/plan", scheduled: "/content/library?status=scheduled", published: "/content/queue", all: "/content/library" };
    const html = renderToStaticMarkup(<><C.Workboard state={{ kind: "loaded", data }} links={links} onRetry={() => undefined} /><C.ActivityGrid state={{ kind: "loaded", data }} links={links} /></>);
    for (const href of Object.values(links)) expect(html).toContain(`href="${href.replace(/&/gu, "&amp;")}"`);
    expect(html).toContain("aria-label=\"Ждёт одобрения: 2. Открыть\"");
    expect(html).toContain("↑ 2 к прошлой неделе");
    expect(html).toContain('data-trend="up"');
    expect(html).toContain('href="/content/posts/u1?returnTo=%2F"');
    expect(html).toContain('<time dateTime="2026-12-09T10:00:00.000Z"');
    expect(html).toContain('src="/api/files/out/a.jpg"');
    expect(html).toContain("Polar · Ждёт одобрения");
    const err = renderToStaticMarkup(<C.Workboard state={{ kind: "error" }} links={links} onRetry={() => undefined} />);
    expect(err).toContain("Счётчики не показываем как нули");
    expect(err).toContain("Повторить");
    const empty = renderToStaticMarkup(<C.ActivityGrid state={{ kind: "loaded", data: { ...data, upcoming: [], recent: [] } }} links={links} />);
    expect(empty).toContain("Пока ничего не запланировано");
    expect(empty).toContain("Открыть контент-план");
  });

  it("galleryPalette: brand colours with readable text and a distinct accent; neutral without colours (SA style-gallery)", () => {
    expect(C.galleryPalette(["#0B1F33", "#2FA8FF"])).toEqual({ bg: "#0B1F33", text: "#ffffff", accent: "#2FA8FF", branded: true });
    expect(C.galleryPalette([]).branded).toBe(false);
  });
});

describe("D1: «Назад» never starts the home request again (live address, once per tab)", () => {
  const handoff = { autostart: true, briefRef: null, launch: "6f1c0a52-3c1e-4f39-9c55-2f4f3b1d7a10" };
  const store = (m: Record<string, string>) => ({ getItem: (k: string) => m[k] ?? null });
  it("starts only while the live address still has autostart=1", () => {
    expect(F.autostartDecision("http://x/content/studio?format=carousel&autostart=1", handoff, store({}))).toEqual({ start: true, reopen: null });
    // back: the cached server tree still says autostart=true, but the address was cleaned by replaceState
    expect(F.autostartDecision("http://x/content/studio?format=carousel", handoff, store({}))).toEqual({ start: false, reopen: null });
    expect(F.autostartDecision("http://x/content/studio?autostart=1", { ...handoff, autostart: false }, store({}))).toEqual({ start: false, reopen: null });
  });
  it("a request already started in this tab reopens its carousel (or waits while it is being created) instead of creating a second", () => {
    const id = "11111111-2222-3333-4444-555555555555";
    expect(F.autostartDecision("http://x/s?autostart=1", handoff, store({ [F.launchMarker(handoff.launch)]: id }))).toEqual({ start: false, reopen: id });
    const now = 1_000_000_000;
    expect(F.autostartDecision("http://x/s?autostart=1", handoff, store({ [F.launchMarker(handoff.launch)]: `pending:${now - 10_000}` }), now)).toEqual({ start: false, reopen: null });
    // a tab closed mid-request leaves «pending»: after 2 min it is stale and the start goes to the server, which returns the carousel if it exists
    expect(F.autostartDecision("http://x/s?autostart=1", handoff, store({ [F.launchMarker(handoff.launch)]: `pending:${now - F.PENDING_STALE_MS - 1}` }), now)).toEqual({ start: true, reopen: null });
    expect(F.autostartDecision("http://x/s?autostart=1", handoff, store({ [F.launchMarker(handoff.launch)]: "pending" }), now)).toEqual({ start: true, reopen: null });
  });
  it("the studio link carries one launch id per request", () => {
    const q = new URL(B.studioHref({ business: "polar", language: "lv", brief: "x", autostart: true, launch: handoff.launch }), "http://x").searchParams;
    expect(q.get("launch")).toBe(handoff.launch);
  });
});

describe("D2: another business never inherits the composer state of the previous one", () => {
  it("the draft is kept per business and a foreign or old draft restores nothing", () => {
    const polar = JSON.stringify({ business: "polar", text: "Polar pirts", preset: "sale", occasionId: "christmas-2026", query: "pirts", trend: { id: "t", kind: "card", title: "Ziema" } });
    expect(B.homeDraftKey("polar")).not.toBe(B.homeDraftKey("homestory"));
    expect(B.readHomeDraft(polar, "polar")).toMatchObject({ text: "Polar pirts", preset: "sale", occasionId: "christmas-2026", query: "pirts" });
    expect(B.readHomeDraft(polar, "homestory")).toEqual({ business: "homestory", text: "", preset: "auto", occasionId: null, query: null, trend: null });
    expect(B.readHomeDraft(JSON.stringify({ text: "old unkeyed" }), "polar").text).toBe("");
    expect(B.readHomeDraft("{broken", "polar").text).toBe("");
  });
  it("«Сегодня» remounts the composer and the board when the header business changes (key = scope), for owner, old view and SMM", async () => {
    const src = (await import("node:fs")).readFileSync("src/app/(app)/page.tsx", "utf8");
    const composers = src.match(/<HomeComposer [^>]*>/gu) ?? [];
    expect(composers).toHaveLength(3);
    expect(composers.every((c) => c.includes("key={home.composer.scope}"))).toBe(true);
    expect((src.match(/<HomeBoard [^>]*>/gu) ?? []).every((c) => c.includes("key={home.board.scope}"))).toBe(true);
  });
});

describe("follow-ups: carousel stage fits above the action bar; library counts wait for data", () => {
  it("1568×783 laptop: the whole slide and its ‹ › row end above the sticky bar", async () => {
    const { stageWidthFor } = await import("@/app/(app)/content/posts/[id]/carousel-panel");
    const vh = 783, top = 190, bar = 64;
    for (const ratio of [4 / 5, 1, 9 / 16]) {
      const w = Math.min(540, stageWidthFor(vh, top, bar, ratio));
      const slideBottom = top + w / ratio, navBottom = slideBottom + 12 + 44;
      expect(navBottom).toBeLessThanOrEqual(vh - 12 - bar);
    }
    expect(stageWidthFor(400, 300, 64, 0.8)).toBe(200); // a tiny window keeps a usable minimum
  });
  it("the library status chips show a placeholder, not «0», until the first answer", async () => {
    const { LibraryView } = await import("@/app/(app)/content/library/library-view");
    const html = renderToStaticMarkup(<LibraryView businesses={["polar"]} writable={["polar"]} scope="polar" />);
    expect(html).toContain('data-testid="status-count-skeleton"');
    expect(html).not.toMatch(/<span class="opacity-70">0<\/span>/u);
  });
});
