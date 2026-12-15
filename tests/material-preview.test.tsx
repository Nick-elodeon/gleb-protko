/**
 * Owner 15.12: «на вкладке монтаж мне не хватает предпросмотра видео, когда я их выбираю. хотелось бы нажать на видео и просмотреть что я
 * выбираю». Every picker of materials for a montage: the thumbnail opens the preview, the pick mark is a separate button (never nested),
 * the preview's ONE primary button toggles the same pick the grid shows, ← → (buttons and keys) walk the same list.
 * No DOM here: the hook-free parts (row, tile, footer) are called directly and their handlers pressed; the rest is rendered statically.
 */
import { describe, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }) }));
const { MaterialRow, MaterialPicker, materialPreviewItem } = await import("@/app/(app)/content/video/from-materials");
const { PreviewFooter, previewKeyAction, stepPreview, frameText, lengthText } = await import("@/components/content/media-preview");
const { PhotoTile, MaterialPhotoGrid } = await import("@/components/content/material-photo-grid");
const { speechText } = await import("@/lib/pool/material-info");

type El = ReactElement<Record<string, unknown> & { children?: ReactNode }>;
/** host elements (button, div…) of a hook-free component's output, depth-first; components inside are not expanded */
function hosts(node: ReactNode, out: El[] = []): El[] {
  if (Array.isArray(node)) { for (const n of node) hosts(n, out); return out; }
  if (!isValidElement(node)) return out;
  const el = node as El;
  if (typeof el.type === "string") out.push(el);
  hosts(el.props.children, out);
  return out;
}
const byTestId = (root: ReactNode, id: string) => hosts(root).filter((e) => e.props["data-testid"] === id);
const one = (root: ReactNode, id: string) => { const l = byTestId(root, id); expect(l).toHaveLength(1); return l[0]!; };
const click = (el: El) => (el.props.onClick as (e: unknown) => void)({ detail: 0, preventDefault() {}, stopPropagation() {} });
const text = (node: ReactNode): string => (Array.isArray(node) ? node.map(text).join("") : typeof node === "string" || typeof node === "number" ? String(node) : isValidElement(node) ? text((node as El).props.children) : "");

const mat = (n: number, extra: Record<string, unknown> = {}) => ({ id: `00000000-0000-4000-8000-00000000000${n}`, assetId: `00000000-0000-4000-8000-0000000000a${n}`, name: `IMG_24${n}0.MOV`, bytes: 4e8, durationSec: 63, business: "polar", createdAt: `2026-12-1${n}T10:00:00Z`, ...extra });

describe("«Из Материалов»: a row = [look] + [pick], two separate buttons", () => {
  it("a tap on the thumbnail opens the preview and never picks", () => {
    const onPreview = vi.fn(), onToggle = vi.fn();
    const row = MaterialRow({ m: mat(1), on: false, canAdd: true, onPreview, onToggle });
    click(one(row, "material-preview"));
    expect(onPreview).toHaveBeenCalledTimes(1);
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("a tap on «Добавить» picks and never opens the preview; the two buttons are siblings, not nested", () => {
    const onPreview = vi.fn(), onToggle = vi.fn();
    const row = MaterialRow({ m: mat(1), on: false, canAdd: true, onPreview, onToggle });
    const pick = one(row, "material-pick");
    click(pick);
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(onPreview).not.toHaveBeenCalled();
    expect(byTestId(one(row, "material-preview"), "material-pick")).toHaveLength(0);
    expect(byTestId(pick, "material-preview")).toHaveLength(0);
    expect(pick.props["aria-pressed"]).toBe(false);
    expect(text(pick)).toContain("Добавить");
  });

  it("a lost file can still be looked at, but not added; a full reel blocks only adding", () => {
    const lost = MaterialRow({ m: mat(2, { lost: true }), on: false, canAdd: false, onPreview: () => {}, onToggle: () => {} });
    expect(byTestId(lost, "material-preview")).toHaveLength(1);
    expect(byTestId(lost, "material-pick")).toHaveLength(0);
    const full = MaterialRow({ m: mat(3), on: false, canAdd: false, onPreview: () => {}, onToggle: () => {} });
    expect(one(full, "material-pick").props.disabled).toBe(true);
    const picked = MaterialRow({ m: mat(3), on: true, canAdd: false, onPreview: () => {}, onToggle: () => {} });
    expect(one(picked, "material-pick").props.disabled).toBe(false);
  });

  it("static page: one look button and one pick button per video, no button inside a button, the hint says which does what", () => {
    const html = renderToStaticMarkup(<MaterialPicker materials={[mat(1), mat(2), mat(3, { business: "homestory" })]} business="polar" pickedIds={[mat(1).id]} onToggle={() => {}} full={false} />);
    expect((html.match(/data-testid="material-preview"/g) ?? []).length).toBe(2);
    expect((html.match(/data-testid="material-pick"/g) ?? []).length).toBe(2);
    expect(html).not.toMatch(/<button(?:(?!<\/button>).)*<button/su);
    expect(html).toContain('data-testid="material-tap-hint"');
    // the grid loads posters only: no <video> until a mouse rests on a thumbnail
    expect(html).not.toContain("<video");
    expect(html).toContain("/api/pool/00000000-0000-4000-8000-0000000000a1/thumb");
    // no «Готово» bar unless the screen asks for it (Реализовать has its own sticky bar)
    expect(html).not.toContain('data-testid="material-done-bar"');
  });

  it("«Новый ролик»: the sticky «Выбрано: N · Готово» bar under the list", () => {
    const html = renderToStaticMarkup(<MaterialPicker materials={[mat(1), mat(2)]} business="polar" pickedIds={[mat(1).id, mat(2).id]} onToggle={() => {}} full={false} onDone={() => {}} />);
    expect(html).toMatch(/data-testid="material-done-bar"[^>]*>.*Выбрано: 2.*data-testid="material-done"[^>]*>Готово</su);
    expect(html).toMatch(/class="sticky bottom-0[^"]*"[^>]*data-testid="material-done-bar"/u);
  });
});

describe("the preview: ONE primary button in sync with the grid, ← → through the same list", () => {
  it("«Выбрать» in the preview picks the video the grid then shows as picked; «Убрать из выбора» takes it back", () => {
    let picked: string[] = [];
    const toggle = (id: string) => { picked = picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]; };
    const m = mat(1);
    const footer = (on: boolean) => PreviewFooter({ at: 0, total: 3, picked: on, pickedCount: picked.length, onAt: () => {}, onToggle: () => toggle(m.id) });
    const b1 = one(footer(picked.includes(m.id)), "preview-pick");
    expect(text(b1)).toBe("Выбрать");
    expect(b1.props.className).toContain("btn-primary");
    click(b1);
    expect(picked).toEqual([m.id]);
    // the grid row, drawn from the same pick
    const row = MaterialRow({ m, on: picked.includes(m.id), canAdd: true, onPreview: () => {}, onToggle: () => toggle(m.id) });
    expect(one(row, "material-pick").props["aria-pressed"]).toBe(true);
    expect(text(one(row, "material-pick"))).toContain("В ролике");
    // back in the preview: the same button now removes
    const b2 = one(footer(picked.includes(m.id)), "preview-pick");
    expect(text(b2)).toBe("Убрать из выбора");
    click(b2);
    expect(picked).toEqual([]);
    // a tap on the grid's mark is seen by the preview too
    click(one(MaterialRow({ m, on: false, canAdd: true, onPreview: () => {}, onToggle: () => toggle(m.id) }), "material-pick"));
    expect(text(one(footer(picked.includes(m.id)), "preview-pick"))).toBe("Убрать из выбора");
  });

  it("the order number of an ordered pick (photos) is kept on the button; a blocked item says why and cannot be picked", () => {
    expect(text(one(PreviewFooter({ at: 1, total: 4, picked: true, order: 2, onAt: () => {}, onToggle: () => {} }), "preview-pick"))).toBe("Убрать из выбора· № 2");
    const blocked = PreviewFooter({ at: 1, total: 4, picked: false, blocked: "Уже выбрано 10 фото", onAt: () => {}, onToggle: () => {} });
    expect(one(blocked, "preview-pick").props.disabled).toBe(true);
    expect(text(one(blocked, "preview-blocked"))).toContain("10 фото");
    // a picked item is never blocked from being removed
    expect(one(PreviewFooter({ at: 1, total: 4, picked: true, blocked: "x", onAt: () => {}, onToggle: () => {} }), "preview-pick").props.disabled).toBe(false);
  });

  it("← → buttons: previous / next in the list, stopped at the ends; «2 из 3»", () => {
    const onAt = vi.fn();
    const mid = PreviewFooter({ at: 1, total: 3, picked: false, onAt, onToggle: () => {} });
    expect(text(one(mid, "preview-pos"))).toBe("2 из 3");
    click(one(mid, "preview-next"));
    click(one(mid, "preview-prev"));
    expect(onAt.mock.calls).toEqual([[2], [0]]);
    const first = PreviewFooter({ at: 0, total: 3, picked: false, onAt, onToggle: () => {} });
    expect(one(first, "preview-prev").props.disabled).toBe(true);
    const last = PreviewFooter({ at: 2, total: 3, picked: false, onAt, onToggle: () => {} });
    expect(one(last, "preview-next").props.disabled).toBe(true);
  });

  it("keys: ← → move, not while typing, not on the focused player (it seeks), not with a modifier; no wrap at the ends", () => {
    expect(previewKeyAction("ArrowRight", { tagName: "BUTTON" })).toBe(1);
    expect(previewKeyAction("ArrowLeft", { tagName: "DIV" })).toBe(-1);
    expect(previewKeyAction("ArrowLeft", null)).toBe(-1);
    expect(previewKeyAction("ArrowRight", { tagName: "INPUT" })).toBeNull();
    expect(previewKeyAction("ArrowRight", { tagName: "TEXTAREA" })).toBeNull();
    expect(previewKeyAction("ArrowRight", { tagName: "VIDEO" })).toBeNull();
    expect(previewKeyAction("ArrowRight", { tagName: "DIV", isContentEditable: true })).toBeNull();
    expect(previewKeyAction("ArrowRight", { tagName: "DIV" }, { meta: true })).toBeNull();
    expect(previewKeyAction("Enter", { tagName: "DIV" })).toBeNull();
    expect([stepPreview(0, -1, 3), stepPreview(0, 1, 3), stepPreview(2, 1, 3), stepPreview(0, 1, 0)]).toEqual([0, 1, 2, 0]);
  });

  it("what the preview says about a file: length, frame shape, the recognised speech as one readable line", () => {
    expect([lengthText(63), lengthText(59.6), lengthText(null)]).toEqual(["1:03", "1:00", "—"]);
    expect(frameText(1080, 1920)).toBe("вертикальное · 1080×1920");
    expect(frameText(1920, 1080)).toBe("горизонтальное · 1920×1080");
    expect(frameText(null, 1080)).toBeNull();
    expect(speechText([{ text: "Привет" }, { text: "," }, { text: "это" }, { text: "Polar" }, { text: "." }])).toBe("Привет, это Polar.");
    expect(speechText([{ text: "слово ".repeat(1000) }], 50).length).toBeLessThanOrEqual(51);
    const it = materialPreviewItem(mat(1));
    expect(it).toMatchObject({ kind: "video", src: "/api/pool/00000000-0000-4000-8000-0000000000a1/original", poster: "/api/pool/00000000-0000-4000-8000-0000000000a1/thumb", infoId: mat(1).id });
  });
});

describe("«Реализовать» photos: the photo opens large, the round mark picks", () => {
  const photo = { assetId: "p1", thumb: "/api/pool/m1/thumb", src: "/api/pool/m1/preview", createdAt: "2026-12-10T10:00:00Z", description: "Купель зимой" };
  it("a tap on the photo opens the preview, a tap on the mark picks; never the other way round", () => {
    const onPreview = vi.fn(), onPick = vi.fn();
    const tile = PhotoTile({ p: photo, on: true, badge: 3, mark: null, testid: "realise-photo", onPreview, onPick });
    click(one(tile, "realise-photo-open"));
    expect([onPreview.mock.calls.length, onPick.mock.calls.length]).toEqual([1, 0]);
    const mark = one(tile, "realise-photo");
    click(mark);
    expect([onPreview.mock.calls.length, onPick.mock.calls.length]).toEqual([1, 1]);
    expect(mark.props["aria-pressed"]).toBe(true);
    expect(text(mark)).toBe("3");
    expect(byTestId(one(tile, "realise-photo-open"), "realise-photo")).toHaveLength(0);
  });
  it("the grid with a preview: one open + one mark per photo, no nested buttons; without it the old one-tap pick stays (slide picker)", () => {
    const photos = [photo, { ...photo, assetId: "p2" }];
    const withPreview = renderToStaticMarkup(<MaterialPhotoGrid photos={photos} picked={(p) => p.assetId === "p1"} onPick={() => {}} preview={{ pickedCount: 1 }} badge={(p) => (p.assetId === "p1" ? 1 : null)} />);
    expect((withPreview.match(/data-testid="realise-photo-open"/g) ?? []).length).toBe(2);
    expect((withPreview.match(/aria-pressed="true"[^>]*data-testid="realise-photo"/g) ?? []).length).toBe(1);
    expect(withPreview).not.toMatch(/<button(?:(?!<\/button>).)*<button/su);
    const plain = renderToStaticMarkup(<MaterialPhotoGrid photos={photos} picked={() => false} onPick={() => {}} />);
    expect(plain).not.toContain("realise-photo-open");
  });
});

describe("every montage picker has the preview", () => {
  const src = (p: string) => readFileSync(p, "utf8");
  it("Новый ролик, Реализовать (videos, picked list, photos), Ремикс, the editor's «Свой материал»", () => {
    expect(src("src/app/(app)/content/video/from-materials.tsx")).toContain("<MediaPreview");
    expect(src("src/app/(app)/content/video/start.tsx")).toMatch(/<MediaPreview[\s\S]*data-testid="start-item-preview"/u);
    expect(src("src/app/(app)/content/plan/realise/[id]/realise-screen.tsx")).toMatch(/realise-picked-preview[\s\S]*<MediaPreview[\s\S]*preview=\{\{ pickedCount/u);
    expect(src("src/app/(app)/content/video/remix/remix-studio.tsx")).toMatch(/data-testid="remix-preview"[\s\S]*<MediaPreview/u);
    expect(src("src/app/(app)/content/video/[id]/timeline-tools.tsx")).toMatch(/MediaThumb[\s\S]*insert-photo-add[\s\S]*<MediaPreview/u);
  });
  it("hover playback respects «reduce motion» and touch; the grid never preloads the file", () => {
    const s = src("src/components/content/media-preview.tsx");
    expect(s).toMatch(/prefers-reduced-motion: reduce/u);
    expect(s).toMatch(/\(hover: hover\) and \(pointer: fine\)/u);
    expect(s).toMatch(/pointerType !== "mouse"/u);
    expect(s).toMatch(/\{live && video && <video/u);
  });
});
