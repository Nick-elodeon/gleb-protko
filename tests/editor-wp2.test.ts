/**
 * WP-2 «Редактор монтажа» (09.12 acceptance «как Глеб»): back navigation, one language control, export kept, dropped b-roll stays in
 * the project, human recognition details, «Смонтировать заново» asks, phone tabs under the pinned preview.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { editorBack, LIBRARY_VIDEO } from "@/lib/video-editor/editor-back";
import { speechLogSummary } from "@/lib/video-editor/speech-log-text";
import { withReturnTo } from "@/lib/ui/return-to";

const DIR = "src/app/(app)/content/video/[id]";
const editor = readFileSync(`${DIR}/editor.tsx`, "utf8");
const publish = readFileSync(`${DIR}/panel-publish.tsx`, "utf8");
const tools = readFileSync(`${DIR}/timeline-tools.tsx`, "utf8");
const cm = readFileSync(`${DIR}/claude-montage.tsx`, "utf8");
const css = readFileSync(`${DIR}/editor-layout.css`, "utf8");
const drafts = readFileSync("src/app/(app)/content/library/video-drafts.tsx", "utf8");

describe("P0-5 «Назад» goes where the person came from", () => {
  it("returnTo from the Library «Видео» (with its filters) → back to it, labelled «Библиотека»", () => {
    const href = withReturnTo("/content/video/abc", "/content/library?format=reel&q=шторы");
    const back = new URL(href, "https://x").searchParams.get("returnTo");
    expect(editorBack(back, null)).toEqual({ href: "/content/library?format=reel&q=шторы", label: "Библиотека" });
  });
  it("post page / start page / Материалы", () => {
    expect(editorBack("/content/posts/p1", null)).toEqual({ href: "/content/posts/p1", label: "К посту" });
    expect(editorBack("/content/video", null).label).toBe("К монтажу");
    expect(editorBack("/content/pool", null).label).toBe("Материалы");
  });
  it("no returnTo: the project's post, else the Library «Видео» — never the montage start page", () => {
    expect(editorBack(null, "p9")).toEqual({ href: "/content/posts/p9", label: "К посту" });
    expect(editorBack(null, null)).toEqual({ href: LIBRARY_VIDEO, label: "Библиотека" });
    expect(editorBack(null, null).href).not.toBe("/content/video");
  });
  it("foreign or looping addresses are refused", () => {
    expect(editorBack("https://evil.example/x", null).href).toBe(LIBRARY_VIDEO);
    expect(editorBack("//evil.example", null).href).toBe(LIBRARY_VIDEO);
    expect(editorBack("/content/video/abc?captions=1", null).href).toBe(LIBRARY_VIDEO);
  });
  it("the editor uses it for the arrow and the ⋯ item; the Library cards pass returnTo", () => {
    expect(editor).toContain("const leave = async (to = back.href) =>");
    expect(editor).not.toContain('leave = async (to = "/content/video")');
    expect(editor).toContain('<span className="ed-back-label">{back.label}</span>');
    expect(drafts).toContain("withReturnTo(`/content/video/${p.id}`, here)");
    expect(drafts).toContain('data-testid="library-video-drafts-retry"');
  });
});

describe("P2-10 recognition details in plain words", () => {
  it("the journal becomes 2–4 human lines; no engine names, no English", () => {
    const lines = speechLogSummary([
      "VAD speech here: 0.4–7.9, 9.1–14.0 (12.4 s)", "stored: none", "server whisper.cpp: 31 words, guard dropped 0, coverage 82% holes 9.1–11.0",
      "server: polar, speech ru, 14.0 s; VAD speech …", "using server (whisper.cpp): 31 words, not recognised 9.1–11.0",
      "device VAD: 2 window(s) 0.4–7.9 · skipped 1.0 s of 14.0 s",
    ]);
    expect(lines).toEqual(["Речь в ролике: около 12 с.", "Речь распознал сервер панели: 31 слов.", "Не распознано: 0:09–0:11. Впишите эти слова на вкладке «Текст» или повторите."]);
    expect(lines.join(" ")).not.toMatch(/whisper|VAD|guard|device|server|gemini/iu);
  });
  it("failures and the background job", () => {
    expect(speechLogSummary(["no sound track"])).toEqual(["В видео нет звуковой дорожки."]);
    expect(speechLogSummary(["server: unavailable — 502", "device: failed — WEBGPU_REQUIRED: x"])).toEqual(["Сервер распознавания не ответил.", "На этом компьютере распознать не получилось."]);
    expect(speechLogSummary(["result: 40 words from gemini; coverage 100%", "translated 9 cards ru → lv, version 4"])).toEqual(["Речь распознал сервер панели: 40 слов.", "Титры переведены: LV."]);
    expect(speechLogSummary(["server: still running — not waiting longer here"])[0]).toContain("вкладку можно закрыть");
  });
  it("the editor shows only the summary", () => {
    expect(editor).toContain("const human = speechLogSummary(ed.speechLog);");
    expect(editor).not.toContain("ed.speechLog.map((l, i) => <li key={i}>{l}</li>)");
  });
});

describe("P1-5 / P1-6 / P2-17 / P2-19", () => {
  it("export is always saved to the project; the post only as decided (H2/M1)", () => {
    expect(publish).toContain("if (ed.canWrite && !(await upload(done, toPost))) setFailed(version);");
    expect(publish).toContain('if (toPost !== undefined) fd.set("toPost", toPost ? "1" : "0");');
    // the person's press asks BEFORE the render: locked → project only (+ unschedule for scheduled), ready/approved → default project only
    expect(publish).toContain('if (info?.postId && LOCKED.has(st)) { setAsk({ kind: "locked"');
    expect(publish).toContain('if (info?.postId && ASK.has(st)) { setAsk({ kind: "replace"');
    expect(publish).toMatch(/autoFocus onClick=\{\(\) => void run\(false\)\} data-testid="export-project-only"/u);
    expect(publish).toContain('{ method: "PATCH", body: { action: "unschedule" } }');
    expect(editor).toContain('setAskSignal((n) => n + 1); }} data-testid="ed-export"');
    // the render frees the speech model on the GPU first
    expect(publish).toContain("m.releaseAsrModel()");
    expect(publish).not.toContain("if (ed.canWrite && !(ed.project.postId || link?.postId)) await upload(done);");
    expect(publish).toContain('data-testid="export-saved-where"');
  });
  it("a dropped file becomes b-roll of THIS project; a new project only from ⋯", () => {
    expect(editor).toContain("uploadFile(f, project.business");
    expect(editor).toContain("/api/video/projects/${project.id}/broll");
    expect(editor).toContain("inserts: [...(p.inserts ?? []), ins]");
    expect(editor).not.toMatch(/leave\(`\/content\/video\?\$\{DROPPED_PARAM\}/u);
    expect(tools).toContain('data-testid="insert-upload"');
  });
  it("H1/M2: an uploaded file passes the server gate; no «Есть ли люди в кадре?» (owner 10.12); another brand never; a video opens the piece picker", () => {
    expect(editor).toContain("/api/video/projects/${project.id}/broll?asset=${o.assetId}");
    expect(editor).not.toContain("people_unknown");
    expect(editor).not.toContain('data-testid="people-ask"');
    expect(editor).not.toContain("setPeopleAsk");
    expect(editor).toContain("setPickerStart({ id: o.materialId, kind: \"video\"");
    expect(tools).toContain("useState<Card | null>(initial ?? null)");
    const route = readFileSync("src/app/api/video/projects/[id]/broll/route.ts", "utf8");
    expect(route).toContain("const gate = await insertCheck(b.assetId, project.business);");
    expect(readFileSync("src/app/api/video/projects/[id]/versions/route.ts", "utf8")).toContain("await assertNewInserts(project.business, prev, b.doc);");
  });
  it("M3: leaving while a file uploads asks first", () => {
    expect(editor).toContain('if (dropUp && !window.confirm(tl("montage.editor.wp2.drop.leaveConfirm"');
  });
  it("F3: an automatic montage never recognises a guessed speech language — the card waits for one press", () => {
    expect(editor).toContain("const [langGate, setLangGate] = useState(() => autoClaude && !doc.claude && canWrite && !speechOk);");
    expect(editor).toContain("const waitWords = (autoClaude && retime !== \"done\") || langGate;");
    expect(editor).toContain("setProj((d) => ({ ...d, speechLanguage: p.speech, speechLanguageConfirmed: true }));");
    expect(editor).toContain("useState(autoClaude && !doc.claude && canWrite && ai.planner && !langGate)");
    expect(editor).toContain("const to = pending?.captionLanguage ?? gateCaptions.current;");
    expect(readFileSync("src/lib/video-editor/doc.ts", "utf8")).toContain("speechLanguageConfirmed: z.boolean().optional(),");
  });
  it("F3 (integration): a pressed «Смонтировать» with no words and an unconfirmed language shows the same gate card first", () => {
    expect(editor).toContain("if (proj.speechLanguageConfirmed !== true) {");
    expect(editor).toContain("const pair = await new Promise<LangPair>((done) => { manualGate.current = done; setLangGate(true); });");
    // e4c68be: a server-made project awaits the server's words instead of recognising in this browser — the confirmed pair goes to either
    expect(editor).toContain("const words = serverOnly.current ? waitServerWords : getWords;");
    expect(editor).toContain("return words(pair.speech, { captions: pair.captions });");
    // the card's «Смонтировать» resumes the pressed run (no automatic render dialog)
    expect(editor).toContain("if (waiting) { manualGate.current = null; waiting(p); return; }");
  });
  it("L1/L2 and phones: a stored-track switch clears the old error; a failed switch is said; typing unpins the preview", () => {
    expect(editor).toContain("setTranslateError(null);\n      setHist((h) => commit(h, next));");
    expect(editor).toContain("montage.editor.wp2.langs.switchFailed");
    expect(css).toContain(".ed[data-typing] .ed-center { position: static; }");
    expect(editor).toContain("onFocusCapture={(e) => setTyping(isTextField(e.target)");
  });
  it("«Смонтировать заново» asks first; the request and style survive a reload", () => {
    expect(cm).toContain('data-testid="claude-redo-confirm"');
    expect(cm).toContain("onClick={() => (plan ? setConfirmRedo(true) : void run(false))}");
    expect(cm).toContain("sessionStorage.setItem(reqKey, JSON.stringify({ brief, styleId }))");
  });
  it("phones: the tabs pin under the measured preview, not under it", () => {
    expect(css).toMatch(/\.ed \.ed-tabs \{ position: sticky; top: var\(--ed-pin, 0px\)/u);
    expect(editor).toContain('host.style.setProperty("--ed-pin"');
  });
  it("the open tab survives a reload", () => {
    expect(editor).toContain("sessionStorage.setItem(tabKey, tab)");
  });
});
