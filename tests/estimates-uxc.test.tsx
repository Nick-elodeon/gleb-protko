// @vitest-environment jsdom
/**
 * UX batch 16.12, items 6–9 and 24: the Assistant draft survives closing the panel; «Запомнить для всех смет» is off by default;
 * an answer without changes has no «Ждёт подтверждения» (it has «Понятно»); photo pickers have no `capture` (gallery / WhatsApp);
 * hints name no button that does not exist, Telegram once, and the mic says when it is not connected.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";

const calls = vi.hoisted(() => ({ posts: [] as Record<string, unknown>[], history: [] as unknown[], voice: { enabled: false, browser: false } }));
vi.mock("@/lib/api-client", () => ({
  api: vi.fn(async (url: string, o?: { method?: string; body?: Record<string, unknown> }) => {
    if (url.startsWith("/api/voice/transcribe")) return { ...calls.voice };
    if (o?.body && typeof o.body === "object" && "action" in o.body) {
      calls.posts.push(o.body);
      if (o.body.action === "assistant_history") return { history: calls.history };
      if (o.body.action === "assistant_apply") return { estimate: { doc: {}, rev: 2 }, history: calls.history };
    }
    return {};
  }),
  ApiError: class extends Error { status = 0; issues?: { path?: string[] }[] },
  errorMessage: (e: unknown) => String(e),
}));

import { AssistantPanel, ProposalCard, newAssistantDraft } from "@/components/estimates/assistant";
import { PhotoPickButton } from "@/components/estimates/photo-intake";
import { EmptyPhotoZone } from "@/components/estimates/editor";
import { MicButton, resetVoiceStatus } from "@/components/ui/mic-button";
import { ToastProvider } from "@/components/ui/toast";
import { t } from "@/i18n";
import type { AssistantProposal } from "@/lib/estimates/assistant-types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
const flush = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
Element.prototype.scrollIntoView = () => {};
beforeEach(() => { host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); calls.posts.length = 0; calls.history = []; calls.voice = { enabled: false, browser: false }; resetVoiceStatus(); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

const prop = (over: Partial<AssistantProposal> = {}): AssistantProposal => ({ id: "p1", summary: "Тюль считается по ширине окна", changes: [], totalBefore: 100000, totalAfter: 100000, rule: null, questions: [], rev: 1, status: "proposed", at: "2026-12-16T10:00:00Z", note: null, ...over });
const panel = (draft = newAssistantDraft()) => (
  <ToastProvider><AssistantPanel estimateId="e1" empty={false} draft={draft} onClose={() => {}} getRev={() => 1} flush={async () => {}} onApplied={() => {}} onUndoApply={() => true} onStale={async () => {}} learned={{ rules: [], hasText: false }} onReparse={() => {}} /></ToastProvider>
);
const typeInto = async (el: HTMLTextAreaElement, v: string) => { await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, v); el.dispatchEvent(new Event("input", { bubbles: true })); }); };

describe("item 6: the Assistant draft survives switching panels", () => {
  it("typed text and an attached photo come back when the panel is opened again", async () => {
    const draft = newAssistantDraft();
    await act(async () => { root.render(panel(draft)); }); await flush();
    await typeInto(host.querySelector("textarea")!, "окно 2,5 на 2,7, тюль Peri");
    draft.photos.push({ key: "k", preview: "blob:x", id: "img1" });
    await act(async () => { root.render(<div />); });
    await act(async () => { root.render(panel(draft)); }); await flush();
    expect(host.querySelector("textarea")!.value).toBe("окно 2,5 на 2,7, тюль Peri");
    expect(host.querySelectorAll("img").length).toBe(1);
  });
});

describe("item 7: «Запомнить для всех смет» is off by default", () => {
  const withRule = () => { const p = prop({ rule: { text: "двойной подгиб" }, changes: [{ where: "Logs 1", field: "Augstums", before: "1", after: "2" }] }); calls.history = [{ id: "h1", at: p.at, text: "q", images: [], status: "proposed", proposal: p, lessonId: null }]; return p; };
  it("the checkbox is unchecked and applying sends remember:false", async () => {
    withRule();
    await act(async () => { root.render(panel()); }); await flush();
    const box = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(box.checked).toBe(false);
    const apply = [...host.querySelectorAll("button")].find((b) => b.textContent === t("estimates.asst.apply"))!;
    await act(async () => { apply.click(); }); await flush();
    expect(calls.posts.find((b) => b.action === "assistant_apply")?.remember).toBe(false);
  });
  it("ticking it sends remember:true", async () => {
    withRule();
    await act(async () => { root.render(panel()); }); await flush();
    await act(async () => { host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
    const apply = [...host.querySelectorAll("button")].find((b) => b.textContent === t("estimates.asst.apply"))!;
    await act(async () => { apply.click(); }); await flush();
    expect(calls.posts.find((b) => b.action === "assistant_apply")?.remember).toBe(true);
  });
});

describe("item 8: an answer without changes does not wait for confirmation", () => {
  const card = (p: AssistantProposal, status: "proposed" | "dismissed" = "proposed", dismiss = () => {}) =>
    act(async () => { root.render(<ProposalCard p={p} status={status} busy={false} remember={false} onRemember={() => {}} onApply={() => {}} onDismiss={dismiss} />); });
  it("no label, «Понятно» dismisses it", async () => {
    const dismiss = vi.fn();
    await card(prop(), "proposed", dismiss);
    expect(host.textContent).not.toContain("Ждёт подтверждения");
    const ok = host.querySelector<HTMLButtonElement>("[data-gotit]")!;
    expect(ok.textContent).toBe("Понятно");
    expect(host.textContent).not.toContain("Применить");
    await act(async () => { ok.click(); });
    expect(dismiss).toHaveBeenCalled();
  });
  it("after «Понятно» it does not say «Отклонено»", async () => {
    await card(prop(), "dismissed");
    expect(host.textContent).not.toContain("Отклонено");
    expect(host.querySelector("[data-gotit]")).toBeNull();
  });
  it("with changes it still waits, with Применить / Не надо", async () => {
    await card(prop({ changes: [{ where: "Logs 1", field: "Augstums", before: "1", after: "2" }] }));
    expect(host.textContent).toContain("Ждёт подтверждения");
    expect(host.textContent).toContain("Применить");
    expect(host.querySelector("[data-gotit]")).toBeNull();
  });
});

describe("item 9: photo pickers do not force the camera", () => {
  it("no capture attribute on any sketch-photo input", async () => {
    await act(async () => { root.render(<ToastProvider><PhotoPickButton onFiles={() => {}} /><EmptyPhotoZone onFiles={() => {}} />{panel()}</ToastProvider>); }); await flush();
    const inputs = host.querySelectorAll('input[type="file"]');
    expect(inputs.length).toBeGreaterThanOrEqual(3);
    for (const i of inputs) expect(i.hasAttribute("capture")).toBe(false);
  });
});

describe("item 24: hints", () => {
  it("name no ↺ button; Telegram appears in one hint of the list page; suggest hint tells hand edits stay", () => {
    for (const k of ["estimates.fx.handHint", "estimates.fx.liveHint"] as const) expect(t(k)).not.toContain("↺");
    expect(t("estimates.fx.handHint")).toContain(t("estimates.ui.backToCalc"));
    expect(t("estimates.ui.fillHintList")).not.toMatch(/Telegram/);
    expect(t("estimates.ui.voiceHint")).toMatch(/микрофон/);
    expect(t("estimates.ui.suggestHint")).toMatch(/ручные/);
    expect(t("estimates.ui.suggestHint")).not.toMatch(/заменятся/);
  });
  it("the mic says it is not connected instead of vanishing (showOff); without the flag nothing is drawn", async () => {
    await act(async () => { root.render(<ToastProvider><MicButton business="homestory" showOff onText={() => {}} /></ToastProvider>); }); await flush();
    const b = host.querySelector<HTMLButtonElement>('[data-mic="off"]')!;
    expect(b.getAttribute("aria-label")).toBe(t("voice.mic.off"));
    await act(async () => { b.click(); });
    expect(document.body.textContent).toContain(t("voice.mic.off"));
    await act(async () => { root.render(<ToastProvider><MicButton business="homestory" onText={() => {}} /></ToastProvider>); }); await flush();
    expect(host.querySelector("[data-mic]")).toBeNull();
  });
});
