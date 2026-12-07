/**
 * Montage editor screen parity with Social Assist (07.12): layout numbers at 1440×900, the timeline fit, keyboard shortcuts,
 * keyboard drag/trim, the full-viewport mode and the auto-run steps. No browser here: the CSS is checked as text, the maths
 * through the same pure functions the components call (src/lib/video-editor/editor-ui.ts).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { autoRunSteps, ED_GRID, editorGeometry, editorKey, fitPps, hideCard, itemKeyMove, keyTarget, nudgeItem, tabForSelection, TL_GEOMETRY, tickStep } from "@/lib/video-editor/editor-ui";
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
  it("five lanes fit the 276 px box without scrolling (head 42 + ruler 24 + 5×40 + borders)", () => {
    expect(TL_GEOMETRY.headPx + TL_GEOMETRY.rulerPx + 5 * TL_GEOMETRY.lanePx + 2).toBeLessThanOrEqual(g.bottom.h);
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
  it("edit-mode grid: rows 68 / 1fr / clamp(256px, 32vh, 320px), columns 1fr + clamp(380px, 34vw, 560px), SA areas", () => {
    expect(css).toMatch(/\.ed\[data-mode=edit\]\s*\{[^}]*grid-template-rows:\s*68px minmax\(0, 1fr\) clamp\(256px, 32vh, 320px\)/);
    expect(css).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\) clamp\(380px, 34vw, 560px\)/);
    expect(css).toContain('grid-template-areas: "top top" "center side" "bottom bottom"');
  });
  it("full viewport over the panel shell: fixed, inset 0, above the bottom nav (z 40), under dialogs (60) and toasts (70)", () => {
    const shell = /\.ed-shell\s*\{([^}]*)\}/.exec(css)![1];
    expect(shell).toMatch(/position:\s*fixed/);
    expect(shell).toMatch(/inset:\s*0/);
    const z = Number(/z-index:\s*(\d+)/.exec(shell)![1]);
    expect(z).toBeGreaterThan(40);
    expect(z).toBeLessThan(60);
  });
  it("timeline geometry is SA's: ruler 24, names 112, handles 8, sticky ruler; phone 56 / 44 / 84 / 20", () => {
    expect(css).toMatch(/\.ed \.tl-ruler \{[^}]*height: 24px[^}]*position: sticky/);
    expect(css).toMatch(/\.ed \.tl-names \{ width: 112px/);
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
  it("a way out: «←» saves unsaved edits and goes to the list; the page no longer draws its own header row", () => {
    expect(editor).toMatch(/router\.push\("\/content\/video"\)/);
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
    expect(keyTarget(null)).toBe("page");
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
  it("plaques open the «Вставки» tab; captions, b-roll, zooms, pauses, dips get the selection pane", () => {
    expect(tabForSelection({ kind: "anim", key: "a" })).toBe("plaques");
    expect(tabForSelection({ kind: "overlay", key: "o" })).toBe("plaques");
    for (const kind of ["card", "insert", "zoom", "quiet", "dip"] as const) expect(tabForSelection({ kind, key: "0" })).toBeNull();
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
    for (const id of ["auto-download", "auto-edit", "auto-redo", "auto-redo-go", "auto-retry", "auto-hide", "auto-saved"]) expect(dlg).toContain(`"${id}"`);
    expect(dlg).toContain("{scores}");
    expect(editor).toContain("claude.revise(wish)");
  });
});

describe("start screen (SA start)", () => {
  const start = readFileSync("src/app/(app)/content/video/start.tsx", "utf8");
  it("preview, style cards, language chips, brief, scenario, «Дополнительно», «Смонтировать» and a separate «Вручную»", () => {
    for (const id of ["start-preview", "start-remove", "speech-language", "start-brief", "start-script", "start-create", "start-manual", "need-video-reason"]) expect(start).toContain(id);
    expect(start).toMatch(/role="radiogroup" aria-label=\{t\("montage\.start\.style"\)\}/);
    expect(start).toContain('t("montage.start.advanced")');
  });
  it("«Смонтировать» stores the automatic montage in the project (the editor runs it on open); Polar sends no frames", () => {
    expect(start).toMatch(/autoMontage: \{ request: brief\.trim\(\)\.slice\(0, 2000\), frames: business !== "polar"/);
  });
});
