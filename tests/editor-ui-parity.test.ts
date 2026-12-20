/**
 * Montage editor screen parity with Social Assist (07.12): layout numbers at 1440×900, the timeline fit, keyboard shortcuts,
 * keyboard drag/trim, the full-viewport mode and the auto-run steps. No browser here: the CSS is checked as text, the maths
 * through the same pure functions the components call (src/lib/video-editor/editor-ui.ts).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { autoRunSteps, dropRemovedPunches, ED_GRID, editorGeometry, editorKey, fitPps, hideCard, itemKeyMove, keyTarget, laneHeight, nudgeItem, tabForSelection, TL_GEOMETRY, tickStep } from "@/lib/video-editor/editor-ui";
import { applySavedStyle, readSavedStyles, saveStyle } from "@/lib/video-editor/saved-styles";
import { createRunGate, isStopped, runMontage, RunStopped, startAutoRun } from "@/lib/video-editor/run-gate";
import { removeTimelineItem } from "@/lib/video-editor/editor-ui";
import { parseDoc } from "@/lib/video-editor/doc";
import { itemsOf } from "@/lib/video-editor/timeline";
import type { MontageDoc } from "@/lib/video-editor/doc";

const DIR = "src/app/(app)/content/video/[id]";
const css = readFileSync(`${DIR}/editor-layout.css`, "utf8");
const editor = readFileSync(`${DIR}/editor.tsx`, "utf8");
const timeline = readFileSync(`${DIR}/timeline.tsx`, "utf8");
const W = (n: number) => Array.from({ length: n }, (_, i) => ({ id: i, text: `w${i}`, start: i, end: i + 0.8 }));
const doc = (over: Partial<Record<string, unknown>> = {}) => ({
  duration: 30, words: W(5), cards: [{ id: "c0", from: 0, to: 1, start: 0, end: 1.8 }, { id: "c1", from: 2, to: 4, start: 2, end: 4.8 }], overlays: [], zooms: [{ start: 10, end: 12, scale: 1.04 }], captionOff: [],
  cuts: [], anims: [], inserts: [{ id: "b1", assetId: "00000000-0000-4000-8000-000000000001", kind: "video" as const, name: "B-roll", start: 6, end: 8, from: 0, srcDur: 5 }],
  style: { group: { kind: "word" } }, ...over,
}) as unknown as MontageDoc;

describe("layout at 1440×900 (acceptance numbers)", () => {
  const g = editorGeometry(1440, 900);
  it("timeline ≥ 220 px tall and spans the width (minus the 24 px gutters)", () => {
    expect(g.layout).toBe("wide");
    expect(g.bottom.h).toBeGreaterThanOrEqual(220);
    expect(g.bottom.h).toBe(288 - 12);
    expect(editorGeometry(1280, 800).bottom.h).toBe(264 - 12);
    expect(g.bottom.w).toBe(1440 - 2 * ED_GRID.gutterPx);
  });
  it("preview column ≥ 40 % of the width; side column = SA clamp(380px, 34vw, 560px)", () => {
    expect(g.side.w).toBeCloseTo(489.6, 1);
    expect(g.center.w / 1440).toBeGreaterThanOrEqual(0.4);
    expect(g.center.h).toBe(900 - 68 - 288);
  });
  it("a 2 s b-roll block is ≥ 60 px wide at the default zoom, for 30 s, 60 s and 120 s clips", () => {
    const scroller = g.bottom.w - 2 - TL_GEOMETRY.namesPx; // borders + lane names
    for (const dur of [15, 30, 60, 120]) expect(2 * fitPps(scroller, dur)).toBeGreaterThanOrEqual(60);
    const items = itemsOf(doc() as never);
    const b = items.find((i) => i.ref.kind === "insert")!;
    expect((b.end - b.start) * fitPps(scroller, 30)).toBeGreaterThanOrEqual(60);
  });
  it("five lanes fit the box without scrolling: 1440×900 (40 px lanes), 1280×800 and 1366×768 (36 px lanes)", () => {
    for (const [vw, vh] of [[1440, 900], [1280, 800], [1366, 768], [1440, 840], [1440, 860], [1440, 874], [1440, 875], [1920, 1080]]) {
      const b = editorGeometry(vw, vh).bottom.h;
      expect(TL_GEOMETRY.headPx + TL_GEOMETRY.rulerPx + 5 * laneHeight(vh) + 2, `${vw}×${vh}`).toBeLessThanOrEqual(b);
    }
  });
  it("when the lanes do scroll (tools wrapped at 1024, phone) the names scroll with them: names are inside the scroller, sticky", () => {
    expect(timeline).toMatch(/<div className="tl-scroll"[^>]*>\s*<div className="tl-rows">\s*<div className="tl-names"/);
    expect(css).toContain("@media (max-height: 874px) and (min-width: 641px)");
  });
  it("narrow and phone layouts: one column", () => {
    expect(editorGeometry(800, 900).layout).toBe("narrow");
    expect(editorGeometry(390, 844).layout).toBe("phone");
    expect(editorGeometry(390, 844).bottom.h).toBeGreaterThanOrEqual(300);
  });
  it("ruler steps as SA (1 / 2 / 5 s) plus 10 s when squeezed", () => {
    expect([tickStep(120), tickStep(60), tickStep(30), tickStep(10)]).toEqual([1, 2, 5, 10]);
  });
});

describe("layout CSS (SA grid mapped to panel tokens)", () => {
  it("edit-mode grid: rows 68 / 1fr / clamp(264px, 32vh, 320px), columns 1fr + clamp(380px, 34vw, 560px), SA areas", () => {
    expect(css).toMatch(/\.ed\[data-mode=edit\]\s*\{[^}]*grid-template-rows:\s*68px minmax\(0, 1fr\) clamp\(264px, 32vh, 320px\)/);
    expect(css).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\) clamp\(380px, 34vw, 560px\)/);
    expect(css).toContain('grid-template-areas: "top top" "center side" "bottom bottom"');
  });
  it("full viewport over the panel shell: fixed, inset 0, above the sticky top bar (z-menu 50) and phone sheet (55), under dialogs (60) and toasts (70)", () => {
    const shell = /\.ed-shell\s*\{([^}]*)\}/.exec(css)![1];
    expect(shell).toMatch(/position:\s*fixed/);
    expect(shell).toMatch(/inset:\s*0/);
    const z = Number(/z-index:\s*(\d+)/.exec(shell)![1]);
    expect(z).toBeGreaterThan(55);
    expect(z).toBeLessThan(60);
  });
  it("timeline geometry is SA's: ruler 24, names 112, handles 8, sticky ruler; phone 56 / 44 / 84 / 20", () => {
    expect(css).toMatch(/\.ed \.tl-ruler \{[^}]*height: 24px[^}]*position: sticky/);
    expect(css).toMatch(/\.ed \.tl-names \{ width: 112px; flex: none; position: sticky; left: 0/);
    expect(css).toMatch(/\.ed \.tl-lane \{ height: 40px/);
    expect(css).toMatch(/\.ed \.tl-item \.h \{[^}]*width: 8px/);
    expect(css).toContain(".ed .tl-lane { height: 56px; } .ed .tl-item { top: 6px; height: 44px; } .ed .tl-item .h { width: 20px; }");
    expect(css).toContain("@container ed-wrap (max-width: 900px)");
    expect(css).toContain("@container ed-wrap (max-width: 640px)");
  });
  it("panel look, not SA's: no --sa-* tokens, colours through theme()", () => {
    expect(css).not.toMatch(/--sa-|--lg-/);
    expect(css).toContain('theme("colors.line")');
  });
  it("every rule is scoped under .ed / .ed-shell (a global stylesheet must not restyle the panel)", () => {
    const body = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const selectors: string[] = [];
    const re = /([^{}]+)\{/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(body))) {
      const sel = m[1].trim();
      if (!sel || sel.startsWith("@")) continue;
      selectors.push(...sel.split(",").map((s) => s.trim()));
    }
    expect(selectors.length).toBeGreaterThan(50);
    for (const s of selectors) expect(s, s).toMatch(/^\.ed(-shell)?(\b|\[|\s|$)/);
  });
});

describe("editor shell markup", () => {
  it("SA regions: top bar, center (frame + transport), side (tabs + panes), bottom (timeline); edit mode; css imported", () => {
    for (const cls of ['className="ed-shell"', 'className="ed" data-mode="edit"', 'className="ed-top"', 'className="ed-center"', 'className="ed-side"', 'className="ed-bottom"', 'className="ed-tabs"', "ed-frame"]) expect(editor).toContain(cls);
    expect(editor).toContain('import "./editor-layout.css"');
  });
  it("a way out: «←» saves unsaved edits and goes back where the person came from (09.12: returnTo / post / Library); no own header row", () => {
    expect(editor).toContain("const leave = async (to = back.href) =>");
    expect(editor).toContain("router.push(to)");
    expect(editor).toContain('data-testid="ed-back"');
    const page = readFileSync(`${DIR}/page.tsx`, "utf8");
    expect(page).not.toContain(`href="/content/video"`);
    expect(page).not.toMatch(/<div className="space-y-3">/);
  });
  it("tabs stay mounted once visited (an export keeps running on another tab); export from the top bar", () => {
    expect(editor).toContain("hidden={!!paneSel || tab !== x.id}");
    expect(editor).toContain("runSignal={exportSignal}");
  });
  it("timeline: SA header (title, tools, zoom 8–240, «Весь ролик»), keyboard drag/trim on items, empty lanes add", () => {
    expect(timeline).toContain('data-testid="tl-fit"');
    expect(timeline).toContain("TL_ZOOM_MIN");
    expect(timeline).toContain("itemKeyMove(e)");
    expect(timeline).toContain('"tl-add-graphic"');
    expect(timeline).toContain("userZoom.current = true");
  });
  it("no Russian literals in the new screen files", () => {
    for (const f of [`${DIR}/timeline.tsx`, `${DIR}/timeline-tools.tsx`, `${DIR}/auto-run.tsx`, `${DIR}/graphics-menu.tsx`, "src/app/(app)/content/video/start.tsx"]) {
      const code = readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      expect(code, f).not.toMatch(/["'`>][^"'`<]*[А-Яа-яЁё]/);
    }
  });
});

describe("keyboard (SA shortcuts + J/K/L, Home/End, Esc)", () => {
  it("player and history keys on the page", () => {
    expect(editorKey({ key: " " }, "page")).toEqual({ type: "toggle" });
    expect(editorKey({ key: "k" }, "page")).toEqual({ type: "pause" });
    expect(editorKey({ key: "L" }, "page")).toEqual({ type: "play", faster: false });
    expect(editorKey({ key: "j" }, "page")).toEqual({ type: "back", sec: 1 });
    expect(editorKey({ key: "ArrowRight" }, "page")).toEqual({ type: "step", sec: 1 / 30 });
    expect(editorKey({ key: "ArrowLeft", shiftKey: true }, "page")).toEqual({ type: "step", sec: -1 });
    expect(editorKey({ key: "Delete" }, "page")).toEqual({ type: "remove" });
    expect(editorKey({ key: "Backspace" }, "page")).toEqual({ type: "remove" });
    expect(editorKey({ key: "z", ctrlKey: true }, "page")).toEqual({ type: "undo" });
    expect(editorKey({ key: "Z", metaKey: true, shiftKey: true }, "page")).toEqual({ type: "redo" });
    expect(editorKey({ key: "y", ctrlKey: true }, "page")).toEqual({ type: "redo" });
    expect(editorKey({ key: "Home" }, "page")).toEqual({ type: "home" });
    expect(editorKey({ key: "Escape" }, "page")).toEqual({ type: "deselect" });
  });
  it("SA: typing in a field never triggers; a focused control keeps Space/arrows/Delete, but ⌘Z still undoes", () => {
    expect(editorKey({ key: " " }, "field")).toBeNull();
    expect(editorKey({ key: "z", ctrlKey: true }, "field")).toBeNull();
    expect(editorKey({ key: " " }, "control")).toBeNull();
    expect(editorKey({ key: "Delete" }, "control")).toBeNull();
    expect(editorKey({ key: "z", ctrlKey: true }, "control")).toEqual({ type: "undo" });
  });
  it("target classification", () => {
    const at = (hit: string | null) => ({ closest: (sel: string) => (hit && sel.split(",").some((s) => s.trim() === hit) ? {} : null) });
    expect(keyTarget(at("textarea"))).toBe("field");
    expect(keyTarget(at("[role=button]"))).toBe("control");
    expect(keyTarget(at(null))).toBe("page");
    expect(keyTarget(at("[data-tl-key]"))).toBe("page");
    expect(keyTarget(null)).toBe("page");
  });
  it("F1: click a timeline block (it takes focus), then Delete / Space / J / Esc act as on the page", () => {
    const block = { closest: (sel: string) => (sel.includes("[data-tl-key]") || sel.includes("[role=button]") ? {} : null) };
    const target = keyTarget(block);
    expect(target).toBe("page");
    expect(editorKey({ key: "Delete" }, target)).toEqual({ type: "remove" });
    expect(editorKey({ key: "Backspace" }, target)).toEqual({ type: "remove" });
    expect(editorKey({ key: " " }, target)).toEqual({ type: "toggle" });
    expect(editorKey({ key: "j" }, target)).toEqual({ type: "back", sec: 1 });
    expect(editorKey({ key: "Escape" }, target)).toEqual({ type: "deselect" });
    // its own ←/→ move it: the block handler marks the event handled first (defaultPrevented), the editor skips it
    expect(timeline).toMatch(/const k = itemKeyMove\(e\);\s*if \(!k\) return;\s*e\.preventDefault\(\);/);
    expect(editor).toContain("if (e.defaultPrevented) return;");
  });
  it("F6: L plays at 2×, a later Space plays at 1× again (SA)", () => {
    expect(editor).toMatch(/if \(v\.paused\) \{ v\.playbackRate = 1;/);
  });
  it("timeline item: ←/→ move 0.1 s (Shift 1 s), Alt edge, Alt+Shift start edge", () => {
    expect(itemKeyMove({ key: "ArrowRight" })).toEqual({ mode: "move", dt: 0.1 });
    expect(itemKeyMove({ key: "ArrowLeft", shiftKey: true })).toEqual({ mode: "move", dt: -1 });
    expect(itemKeyMove({ key: "ArrowRight", altKey: true })).toEqual({ mode: "r", dt: 0.1 });
    expect(itemKeyMove({ key: "ArrowLeft", altKey: true, shiftKey: true })).toEqual({ mode: "l", dt: -0.1 });
    expect(itemKeyMove({ key: "Enter" })).toBeNull();
  });
});

describe("keyboard drag / trim = the mouse maths", () => {
  const b = () => itemsOf(doc() as never).find((i) => i.ref.kind === "insert")!;
  it("moves a b-roll by 0.1 s / 1 s and keeps its length", () => {
    const d = nudgeItem(doc(), b(), "move", 1)!;
    expect(d.inserts![0]).toMatchObject({ start: 7, end: 9 });
  });
  it("trims the right edge, never under 0.3 s", () => {
    const d = nudgeItem(doc(), b(), "r", -0.5)!;
    expect(d.inserts![0]).toMatchObject({ start: 6, end: 7.5 });
    const tiny = nudgeItem(doc(), b(), "r", -5)!;
    expect(tiny.inserts![0].end - tiny.inserts![0].start).toBeCloseTo(0.3, 5);
  });
  it("a left trim of video b-roll keeps its picture in place (in-point moves)", () => {
    const d = nudgeItem(doc(), b(), "l", 0.5)!;
    expect(d.inserts![0]).toMatchObject({ start: 6.5, end: 8, from: 0.5 });
  });
  it("works on every lane kind: zoom, caption card, plaque", () => {
    const withAnim = doc({ anims: [{ name: "p", label: "x", start: 12, end: 14, fullscreen: false }] });
    const items = itemsOf(withAnim as never);
    expect(nudgeItem(withAnim, items.find((i) => i.ref.kind === "zoom")!, "move", 0.1)!.zooms[0].start).toBeCloseTo(10.1, 5);
    expect(nudgeItem(withAnim, items.find((i) => i.ref.kind === "card")!, "r", 0.1)!.cards[0].end).toBeCloseTo(1.9, 5);
    expect(nudgeItem(withAnim, items.find((i) => i.ref.kind === "anim")!, "move", -1)!.anims![0].start).toBe(11);
  });
  it("a piece split by a cut is locked (as SA)", () => {
    const cut = doc({ cuts: [{ start: 6.5, end: 7 }] });
    const piece = itemsOf(cut as never).find((i) => i.ref.kind === "insert")!;
    expect(piece.locked).toBe(true);
    expect(nudgeItem(cut, piece, "move", 0.1)).toBeNull();
  });
  it("nothing to do at the clip edge → null (no empty history step)", () => {
    const first = itemsOf(doc() as never).find((i) => i.ref.kind === "card")!;
    expect(nudgeItem(doc(), first, "move", -0.1)).toBeNull();
  });
});

describe("selection", () => {
  it("Delete on a caption hides the card (SA), again shows it", () => {
    const d = hideCard(doc(), "c1");
    expect(d.cards[1].hidden).toBe(true);
    expect(hideCard(d, "c1", false).cards[1].hidden).toBeUndefined();
  });
  it("plaques open «Вставки», a caption opens «Титры» with its row (SA); b-roll, zooms, pauses, dips get the selection pane", () => {
    expect(tabForSelection({ kind: "anim", key: "a" })).toBe("plaques");
    expect(tabForSelection({ kind: "overlay", key: "o" })).toBe("plaques");
    expect(tabForSelection({ kind: "card", key: "c0" })).toBe("captions");
    for (const kind of ["insert", "zoom", "quiet", "dip"] as const) expect(tabForSelection({ kind, key: "0" })).toBeNull();
  });
  it("F4: «Титры» is SA's list — rows time + the text as a field in place (no block under the row), redo captions, empty state", () => {
    const tools = readFileSync(`${DIR}/timeline-tools.tsx`, "utf8");
    for (const id of ["caption-list", "caption-row", "card-text", "redo-captions", "empty-captions", "make-captions", "make-automontage"]) expect(tools).toContain(`"${id}"`);
    // 08.12: the «Только титры» / «Сделать титры» status card stands above the list
    expect(editor).toMatch(/x\.id === "captions" && <><CaptionsOnlyStatus ed=\{ed\} onText=\{[^}]*\} \/><CaptionList/);
    // owner 08.12: no confirm — «Сделать титры заново» runs at once, ↶ brings the old captions back
    expect(editor).toContain("montage.list.redoStarted");
    expect(editor).not.toContain("montage.list.redoConfirm");
  });
  it("F5: punch zooms — flagged on the timeline with ×, a removed one stays removed after a revision (SA removedPunches)", () => {
    const items = itemsOf(doc({ zooms: [{ start: 3, end: 3.6, scale: 1.12, snap: true }, { start: 10, end: 12, scale: 1.04 }] }) as never);
    expect(items.filter((i) => i.ref.kind === "zoom").map((i) => !!i.punch)).toEqual([true, false]);
    expect(timeline).toContain('"tl-punch-remove"');
    const rebuilt = [{ start: 3.2, end: 3.8, scale: 1.12, snap: true }, { start: 10, end: 12, scale: 1.04 }, { start: 20, end: 20.6, scale: 1.12, snap: true }];
    expect(dropRemovedPunches(rebuilt, [{ start: 3 }]).map((z) => z.start)).toEqual([10, 20]);
  });
  it("F5: accent colour, «Сохранить как стиль» and «Мои стили» on the start screen (per business)", () => {
    const mem = new Map<string, string>();
    const st = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    saveStyle({ name: "Мой", business: "polar", accent: "#ff0000", look: "karaoke", group: "word" }, st);
    expect(readSavedStyles(st)).toHaveLength(1);
    const base = { palette: { accent: "#000", dark: "#000", light: "#fff", text: "#fff" }, looks: { phrase: { id: "phrase", accent: "#000" }, karaoke: { id: "karaoke", accent: "#000" } }, defaultLook: "phrase", group: { kind: "phrase" } } as never;
    const applied = applySavedStyle(base, { accent: "#ff0000", look: "karaoke", group: "word" }) as unknown as { palette: { accent: string }; defaultLook: string; looks: Record<string, { accent: string }> };
    expect([applied.palette.accent, applied.defaultLook, applied.looks.phrase.accent]).toEqual(["#ff0000", "karaoke", "#ff0000"]);
    expect(readFileSync(`${DIR}/panel-captions.tsx`, "utf8")).toContain('data-testid="accent-color"');
    expect(readFileSync("src/app/(app)/content/video/start.tsx", "utf8")).toContain("start-saved-styles");
  });
  it("F5: «Начать заново» in ⋯; F7: the panel under the full screen is inert", () => {
    expect(editor).toContain('data-testid="start-over"');
    expect(editor).toContain("sib.inert = true");
  });
});

describe("auto-run dialog steps (SA auto-run)", () => {
  it("speech → genre → montage → render → done", () => {
    expect(autoRunSteps({ words: 0, asrBusy: true, waitWords: false, montage: "wait", render: "wait" }).steps.map((s) => s.state)).toEqual(["now", "wait", "wait", "wait"]);
    expect(autoRunSteps({ words: 40, asrBusy: false, waitWords: false, montage: "wait", render: "wait" }).steps.map((s) => s.state)).toEqual(["done", "now", "wait", "wait"]);
    expect(autoRunSteps({ words: 40, asrBusy: false, waitWords: false, montage: "running", render: "wait" }).steps.map((s) => s.state)).toEqual(["done", "done", "now", "wait"]);
    expect(autoRunSteps({ words: 40, asrBusy: false, waitWords: false, montage: "done", render: "running" }).steps.map((s) => s.state)).toEqual(["done", "done", "done", "now"]);
    const done = autoRunSteps({ words: 40, asrBusy: false, waitWords: false, montage: "done", render: "done" });
    expect(done.overall).toBe("done");
  });
  it("a failure of the montage or the render is the failure screen", () => {
    expect(autoRunSteps({ words: 40, asrBusy: false, waitWords: false, montage: "failed", render: "wait" }).overall).toBe("failed");
    expect(autoRunSteps({ words: 40, asrBusy: false, waitWords: false, montage: "done", render: "failed" }).overall).toBe("failed");
  });
  it("the editor warns on closing the tab during the run, and the result offers download, editor, redo, post, scores", () => {
    expect(editor).toMatch(/dirty \|\| autoRunning \|\| exportRunning/);
    const dlg = readFileSync(`${DIR}/auto-run.tsx`, "utf8");
    for (const id of ["auto-download", "auto-edit", "auto-redo", "auto-redo-go", "auto-retry", "auto-hide", "auto-cancel", "auto-saved"]) expect(dlg).toContain(`"${id}"`);
    // F5 real stop: recognition aborted, the render cancelled; F8: a claim taken elsewhere or no AI closes / never opens the dialog
    expect(editor).toMatch(/asrRun\.current\?\.abort\(\); setCancelSignal/);
    expect(editor).toContain("if (!ok) setAutoOpen(false)");
    expect(editor).toContain("canWrite && ai.planner && !langGate)");
    expect(dlg).toContain("{scores}");
    expect(editor).toContain("claude.revise(wish)");
  });
});

describe("start screen (SA start)", () => {
  const start = readFileSync("src/app/(app)/content/video/start.tsx", "utf8");
  it("preview, style cards, language chips, brief, scenario, «Дополнительно», «Смонтировать» and a separate «Вручную»", () => {
    for (const id of ["start-preview", "start-item-remove", "<LangPairPicker", "start-brief", "start-script", "start-create", "start-manual", "need-video-reason"]) expect(start).toContain(id);
    expect(start).toMatch(/role="radiogroup" aria-label=\{t\("montage\.start\.style"\)\}/);
    expect(start).toContain('t("montage.start.advanced")');
  });
  it("«Смонтировать» is ONE server build (main + b-roll), the request = own text + style; the editor's automatic montage comes with the draft", () => {
    // WP-1 09.12: the montage no longer runs in the tab (the draft is a project even if the tab is closed); the draft carries autoMontage
    expect(start).toContain("const request = composeMontageRequest(brief, styleId)");
    expect(start).toContain('"/api/video/from-materials", { method: "POST"');
    expect(readFileSync("src/lib/video-editor/from-materials.ts", "utf8")).toContain("autoMontage: { request: input.request.slice(0, 2000)");
  });
});

describe("re-check fixes N1–N5", () => {
  const cm = readFileSync(`${DIR}/claude-montage.tsx`, "utf8");
  // the real orchestration the hook runs (lib/video-editor/run-gate.ts), with recorders for its effects
  const deferred = <T,>() => { let ok!: (v: T) => void; const p = new Promise<T>((r) => { ok = r; }); return { p, ok }; };
  const harness = () => {
    const gate = createRunGate();
    const phases: string[] = [];
    const log: string[] = [];
    return { gate, phases, log, setPhase: (x: string) => phases.push(x) };
  };
  it("N1a: stop while the stills are taken → phase back to idle, no paid AI call, nothing written", async () => {
    const h = harness();
    const stills = deferred<string[]>();
    const run = runMontage<string[], { plan: string }>({
      gate: h.gate, setPhase: h.setPhase, stills: () => stills.p,
      ask: async () => { h.log.push("ask"); return { plan: "p" }; }, apply: async () => { h.log.push("apply"); }, done: () => h.log.push("done"), fail: () => h.log.push("fail"),
    });
    h.gate.stop(); h.setPhase(""); // the hook's stop()
    stills.ok(["frame"]);
    expect(await run).toBe("stopped");
    expect(h.log).toEqual([]);
    expect(h.phases.at(-1)).toBe("");
    expect(h.phases).not.toContain("running");
  });
  it("N1: stop while the AI works → the plan that arrives is dropped (no apply, no done = no ai_plan version); the polling signal aborts", async () => {
    const h = harness();
    const answer = deferred<{ plan: string }>();
    let signal: AbortSignal | null = null;
    const run = runMontage<string[], { plan: string }>({
      gate: h.gate, setPhase: h.setPhase, stills: async () => [],
      ask: (_s, tk) => { signal = tk.signal; return answer.p; }, apply: async () => { h.log.push("apply"); }, done: () => h.log.push("done"), fail: () => h.log.push("fail"),
    });
    await Promise.resolve(); await Promise.resolve();
    h.gate.stop();
    expect(signal!.aborted).toBe(true);
    answer.ok({ plan: "late" });
    expect(await run).toBe("stopped");
    expect(h.log).toEqual([]);
    expect(h.phases.at(-1)).toBe("");
  });
  it("N1: a complete run applies and finishes once; a failure is reported; an older run never resets a newer run's phase", async () => {
    const h = harness();
    expect(await runMontage<string[], number>({ gate: h.gate, setPhase: h.setPhase, stills: async () => [], ask: async () => 1, apply: async () => { h.log.push("apply"); }, done: () => h.log.push("done"), fail: () => h.log.push("fail") })).toBe("done");
    expect(h.log).toEqual(["apply", "done"]);
    expect(h.phases).toEqual(["stills", "running", ""]);
    expect(await runMontage<undefined, number>({ gate: h.gate, setPhase: h.setPhase, ask: async () => { throw new Error("boom"); }, apply: async () => undefined, done: () => undefined, fail: () => h.log.push("fail") })).toBe("failed");
    const slow = deferred<number>(), h2 = harness();
    const old = runMontage<undefined, number>({ gate: h2.gate, setPhase: h2.setPhase, ask: () => slow.p, apply: async () => undefined, done: () => undefined, fail: () => undefined });
    const fresh = deferred<number>();
    const next = runMontage<undefined, number>({ gate: h2.gate, setPhase: h2.setPhase, firstPhase: "fixing", ask: () => fresh.p, apply: async () => undefined, done: () => undefined, fail: () => undefined });
    slow.ok(1);
    expect(await old).toBe("stopped");
    expect(h2.phases.at(-1)).toBe("fixing"); // the newer run still shows its phase
    fresh.ok(2);
    expect(await next).toBe("done");
  });
  it("N1b: stop while the auto-claim is on its way → no run, even if the claim succeeds", async () => {
    const h = harness();
    const claim = deferred<"claimed">();
    let ran = 0;
    const started = startAutoRun({ gate: h.gate, claim: () => claim.p, run: async () => { ran++; }, onRefused: () => undefined });
    h.gate.stop();
    claim.ok("claimed");
    expect(await started).toBe("stopped");
    expect(ran).toBe(0);
    const h2 = harness();
    expect(await startAutoRun({ gate: h2.gate, claim: async () => "claimed", run: async () => { ran++; }, onRefused: () => undefined })).toBe("started");
    expect(ran).toBe(1);
    const why: string[] = [];
    expect(await startAutoRun({ gate: h2.gate, claim: async () => "taken", run: async () => { ran++; }, onRefused: (w) => why.push(w) })).toBe("taken");
    expect([ran, why]).toEqual([1, ["taken"]]);
  });
  it("N1c: a stopped revision reports «not done», so the dialog does not render", async () => {
    const h = harness();
    const answer = deferred<number>();
    const rev = runMontage<undefined, number>({ gate: h.gate, setPhase: h.setPhase, firstPhase: "fixing", ask: () => answer.p, apply: async () => { h.log.push("apply"); }, done: () => h.log.push("done"), fail: () => undefined });
    h.gate.stop(); answer.ok(1);
    expect(await rev).toBe("stopped");
    expect(h.log).toEqual([]);
    expect(editor).toContain("void claude.revise(wish).then((ok) => { if (ok) startRender(); })");
    expect(cm).toMatch(/return out === "done";/);
  });
  it("N1: the hook uses this orchestration with the run's own token, stops on unmount, Stop in the editor calls it", () => {
    expect(cm).toMatch(/await runMontage</);
    expect(cm).toMatch(/void startAutoRun\(/);
    expect(cm).toMatch(/const call = useCallback\(async \(body: object, tk: RunToken\)/);
    expect(cm).not.toContain("token.current");
    expect(cm).toContain("return () => g.stop();");
    expect(cm).toMatch(/chk\(\); \/\/ stopped while checking: nothing goes into the project\s*loadedPlan\.current = boxed;\s*setIssues\(found\); onApply\(cur\.plan\);/);
    expect(editor).toMatch(/claude\.stop\(\); asrRun\.current\?\.abort\(\)/);
    const g = createRunGate(); const tk = g.start(); g.stop();
    expect([g.live(tk), tk.signal.aborted, g.idle()]).toEqual([false, true, true]);
    expect(() => g.check(tk)).toThrow(RunStopped);
    expect(isStopped(new RunStopped())).toBe(true);
  });
  it("N2: a removed punch zoom is remembered in the saved document, undo forgets it, a revision respects it", () => {
    const d = doc({ zooms: [{ start: 3, end: 3.6, scale: 1.12, snap: true }, { start: 10, end: 12, scale: 1.04 }] });
    const after = removeTimelineItem(d, { kind: "zoom", key: "0" });
    expect(after.zooms).toHaveLength(1);
    expect(after.removedPunches).toEqual([{ start: 3, end: 3.6 }]);
    expect(d.removedPunches).toBeUndefined(); // undo returns to `d`: the entry goes with it
    expect(removeTimelineItem(d, { kind: "zoom", key: "1" }).removedPunches).toBeUndefined(); // a smooth zoom is not remembered
    expect(removeTimelineItem(d, { kind: "card", key: "c0" }).cards[0].hidden).toBe(true);
    expect(dropRemovedPunches([{ start: 3.1, end: 3.7, scale: 1.12, snap: true }], after.removedPunches!)).toEqual([]);
    expect(readFileSync("src/lib/video-editor/editor-ui.ts", "utf8")).toContain("p.zooms = dropRemovedPunches(p.zooms, d.removedPunches ?? [])"); // the logic moved out of editor.tsx
    expect(readFileSync("src/lib/video-editor/doc.ts", "utf8")).toMatch(/removedPunches: z\.array\(z\.object\(\{ start: t, end: t \}\)\)/);
    void parseDoc;
  });
  it("N3: 36 px lanes up to 874 px of height, 40 px from 875", () => {
    expect([laneHeight(768), laneHeight(840), laneHeight(860), laneHeight(874), laneHeight(875)]).toEqual([36, 36, 36, 36, 40]);
    expect(css).toContain("@media (max-height: 874px) and (min-width: 641px)");
  });
  it("N4: Tab onto a block selects it; Space/Enter on the × inside a block press the button", () => {
    expect(timeline).toContain("if (!sel) onSelect(i.ref); }}");
    const xButton = { closest: (sel: string) => (sel === "button" || sel.includes("[data-tl-key]") || sel.includes("button,") ? {} : null) };
    expect(keyTarget(xButton)).toBe("control");
    expect(editorKey({ key: " " }, keyTarget(xButton))).toBeNull();
  });
  it("N5: «Сделать титры заново» whenever there are words, also with no cards", () => {
    const tools = readFileSync(`${DIR}/timeline-tools.tsx`, "utf8");
    expect(tools).toMatch(/const redo = ed\.canWrite && proj\.words\.length > 0 &&/);
    expect(tools).toMatch(/data-testid="empty-captions">\s*\{redo\}/);
  });
});
