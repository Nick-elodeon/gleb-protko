/**
 * Round 6 (14.12): «Когда выпустить?» — on a ~780 px screen the empty place kept for the sticker block pushed «Отмена» / «Одобрить…»
 * below the viewport. Now the body scrolls and the buttons are a fixed footer; the sticker block is there only for a story; the
 * Telegram line names each network; a 4:5 carousel sent as a story is warned about the margins.
 */
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));

import { WhenPicker, initialPlan, stickerBlockShown, storyMargins, channelsNote } from "@/components/content/series/when-picker";

const pick = (story: boolean) => renderToStaticMarkup(<WhenPicker plan={initialPlan(null)} setPlan={() => {}} story={story} />);

describe("sticker space only for a story", () => {
  it("a feed post has no (hidden) sticker block; a story has it", () => {
    expect(stickerBlockShown(false)).toBe(false);
    expect(stickerBlockShown(true)).toBe(true);
    expect(pick(false)).not.toContain('data-testid="story-sticker"');
    expect(pick(true)).toContain('data-testid="story-sticker"');
  });
  it("the carousel dialog no longer reserves it and puts the buttons into the Dialog footer (outside the scrolling body)", () => {
    // round 7: the carousel and the post editor share ONE window (publish-when-dialog.tsx)
    const dlg = readFileSync("src/components/content/series/publish-when-dialog.tsx", "utf8");
    expect(dlg).not.toMatch(/reserveSticker=/);
    expect(dlg).toMatch(/footer=\{[\s\S]*?data-testid="publish-footer"[\s\S]*?data-testid=\{testid\}/);
    expect(dlg.indexOf('data-testid="publish-footer"')).toBeLessThan(dlg.indexOf('data-testid="publish-time"'));
    // the Dialog's body scrolls and its footer stays: the same Dialog every modal uses
    const ui = readFileSync("src/components/ui/dialog.tsx", "utf8");
    expect(ui).toMatch(/min-h-0 flex-1 overflow-y-auto/);
  });
  it("the post editor's «Когда выйдет» is the same window: its buttons are the Dialog footer too", () => {
    const src = readFileSync("src/app/(app)/content/posts/[id]/editor.tsx", "utf8");
    expect(src).toMatch(/<PublishWhenDialog /);
    expect(src).not.toMatch(/EditorWhen/);
  });
});

describe("words", () => {
  it("story with a sticker: each network on its own line", () => {
    expect(channelsNote(["instagram", "facebook"], { sticker: true })).toBe("Instagram: в это время пришлём сторис в Telegram — добавьте стикер и выложите. Facebook: выйдет сам.");
    expect(channelsNote(["instagram", "facebook"], { sticker: true })).not.toMatch(/Пост выйдет сам/);
  });
  it("a 4:5 or 1:1 carousel as a story is warned; a 9:16 one or a feed post is not", () => {
    expect(storyMargins("story", "4:5")).toBe(true);
    expect(storyMargins("story", "1:1")).toBe(true);
    expect(storyMargins("story", "9:16")).toBe(false);
    expect(storyMargins("feed", "4:5")).toBe(false);
  });
});
