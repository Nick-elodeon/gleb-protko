/**
 * «Новый ролик» (owner 09.12: «если захотел — смонтировал, захотел только протитровать — только протитровал»). ONE start screen: a drop
 * zone (+ «Из Материалов»), the list with the MAIN video marked and the rest as b-roll, the business, ONE pair of languages, the style
 * chips and the person's own text, then exactly two big buttons — «Только титры» and «Смонтировать». The old second card
 * («Ролик из видео в боте») is gone.
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }) }));
const { VideoStart } = await import("@/app/(app)/content/video/start");

const BIZ = [{ id: "homestory" as const, name: "HomeStory" }, { id: "polar" as const, name: "Polar" }];
const DEF = { style: {}, frame: { format: "9:16", fit: "cover", pan: 0.5 }, music: {} };
const props = { businesses: BIZ, defaults: { homestory: DEF, polar: DEF }, languages: { homestory: "lv" as const, polar: "lv" as const } };

/** data-testid of interactive elements (input, button, textarea, summary) in document order */
function interactive(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<(input|button|textarea|summary|select)\b([^>]*)>/g)) out.push(/data-testid="([^"]+)"/.exec(m[2])?.[1] ?? `${m[1]}`);
  return out;
}
const LANGS = ["video-lang-ru", "video-lang-lv", "video-lang-en", "caption-lang-pick-ru", "caption-lang-pick-lv", "caption-lang-pick-en"];

describe("Контент → Видео: «Новый ролик», one flow", () => {
  it("empty page: the first interactive element is the drop zone's file input; no button before it, no action buttons yet", () => {
    const html = renderToStaticMarkup(<VideoStart {...props} />);
    expect(interactive(html)[0]).toBe("video-input");
    expect(html.indexOf('data-testid="start-drop"')).toBeLessThan(html.indexOf('data-testid="start-more"'));
    expect(html).toContain("Перетащите видео или нажмите");
    expect(html).not.toContain('data-testid="start-captions"');
    expect(html).not.toContain('data-testid="start-create"');
  });

  it("«Из Материалов» is a source of the same flow (button under the drop zone), not a second card", () => {
    const mat = [{ id: "00000000-0000-4000-8000-000000000001", assetId: "00000000-0000-4000-8000-0000000000a1", name: "IMG_1.MOV", bytes: 9e8, durationSec: 300, business: "homestory", createdAt: "2026-12-08T10:00:00Z" }];
    const html = renderToStaticMarkup(<VideoStart {...props} materials={mat} />);
    expect(interactive(html).slice(0, 2)).toEqual(["video-input", "start-from-materials"]);
    expect(html).not.toContain('data-testid="from-materials"');
  });

  it("three files: the longest is the MAIN one (first), every file says what it is (device files are listened to by the build), no «Сделать основным»; then languages → styles → text → the line «что будет сделано» → ONE button", () => {
    const f = (n: string) => new File([new Uint8Array(10)], n, { type: "video/mp4" });
    const html = renderToStaticMarkup(<VideoStart {...props} initial={{ files: [f("broll1.mp4"), f("talk.mov"), f("broll2.mp4")], metas: [{ duration: 12 }, { duration: 71 }, { duration: 30 }] }} />);
    const items = html.slice(html.indexOf('data-testid="start-items"'));
    expect(items.indexOf("talk.mov")).toBeLessThan(items.indexOf("broll1.mp4"));
    expect((html.match(/data-testid="start-item-main"/g) ?? []).length).toBe(1);
    // owner 13.12: no manual «Сделать основным»; each clip has a tappable label (talks ↔ only the picture)
    expect(html).not.toContain('data-testid="start-make-main"');
    expect((html.match(/data-testid="start-role"/g) ?? []).length).toBe(2);
    expect((html.match(/>послушаю при сборке</g) ?? []).length).toBe(3);
    expect(html).toContain("Каждое видео прослушивается");
    const ids = interactive(html);
    const at = (id: string) => ids.indexOf(id);
    expect(at("start-biz-homestory")).toBeGreaterThan(at("start-item-remove"));
    expect(at("video-lang-ru")).toBeGreaterThan(at("start-biz-polar"));
    expect(ids.slice(at("video-lang-ru"), at("video-lang-ru") + 6)).toEqual(LANGS);
    expect(at("start-style-chip-brand")).toBeGreaterThan(at("caption-lang-pick-en"));
    expect(at("start-brief")).toBeGreaterThan(at("start-style-chip-minimal"));
    // owner 12.12: ONE button; before it the tappable line of what will be done (3 clips, no text → montage with b-roll, plaques, captions)
    expect(ids.slice(at("start-brief") + 1, at("start-brief") + 6)).toEqual(["start-intent-whole", "start-intent-plaques", "start-intent-captions", "start-intent-broll", "start-create"]);
    expect(html).not.toContain('data-testid="start-captions"');
    expect(html).toMatch(/data-testid="start-intent-whole"[^>]*>Нарезка лучших кусков</);
    expect(html).toMatch(/data-testid="start-intent-broll"[^>]*>подсъёмы: 2</);
    expect(html).toMatch(/data-testid="start-create"[^>]*>Сделать</);
    // the style is on by default and ADDS to the text (the text box is empty, it is the person's)
    expect(html).toMatch(/aria-pressed="true"[^>]*data-testid="start-style-chip-brand"/);
    expect(html).toContain("Всё делается на сервере");
    // brand language for both (LV) until changed
    expect(html).toMatch(/aria-checked="true"[^>]*data-testid="video-lang-lv"/);
    expect(html).toMatch(/aria-checked="true"[^>]*data-testid="caption-lang-pick-lv"/);
    // settings stay below the buttons
    expect(html.indexOf('data-testid="start-create"')).toBeLessThan(html.indexOf('data-testid="start-more"'));
  });

  it("«Только титры» is ONE button for any size up to 10 min (owner 12.12: a 1.1 GB 4K reel had it off): never disabled, no «Смонтировать + не резать» detour", () => {
    const f = new File([new Uint8Array(10)], "IMG_2573.MP4", { type: "video/mp4" });
    Object.defineProperty(f, "size", { value: Math.round(1.1 * 1024 ** 3) });
    const big = renderToStaticMarkup(<VideoStart {...props} initial={{ files: [f], metas: [{ duration: 259 }] }} />);
    expect(big).not.toMatch(/data-testid="start-captions"[^>]*disabled=""|disabled=""[^>]*data-testid="start-captions"/);
    expect(big).not.toContain("start-captions-why");
    expect(big).not.toContain("открывает видео в браузере целиком");
    // ONE button «Сделать», never greyed by size; a 4:19 single reel defaults to «Видео целиком» (owner 12.12)
    expect(big).not.toMatch(/disabled=""[^>]*data-testid="start-create"/);
    expect(big).toMatch(/data-testid="start-intent-whole"[^>]*>Видео целиком</);
    // past 10 min the button stays pressable too: the press says why in words (montage.whole.tooLong), nothing is greyed out
    const long = renderToStaticMarkup(<VideoStart {...props} initial={{ files: [f], metas: [{ duration: 700 }] }} />);
    expect(long).not.toMatch(/data-testid="start-captions"[^>]*disabled=""|disabled=""[^>]*data-testid="start-captions"/);
    expect(long).not.toMatch(/disabled=""[^>]*data-testid="start-create"/);
  });

  it("one business in the header scope: no business picker, just its name", () => {
    const file = new File([new Uint8Array(10)], "a.mp4", { type: "video/mp4" });
    const html = renderToStaticMarkup(<VideoStart {...props} businesses={[BIZ[1]]} initial={{ files: [file], metas: [{ duration: 20 }] }} />);
    expect(html).not.toContain('data-testid="start-biz"');
    expect(html).toContain('data-testid="start-biz-one"');
  });

  it("the page: one flow first; no second «Ролик из видео» card; «Архив» tab for projects; the false «никуда не отправляется» hint is gone", () => {
    const page = readFileSync("src/app/(app)/content/video/page.tsx", "utf8");
    const ret = page.slice(page.indexOf("return ("));
    expect(ret.indexOf("<VideoStart")).toBeGreaterThan(0);
    expect(page).not.toContain("<FromMaterials");
    for (const x of ['data-testid="video-music"', "<h2"]) expect(ret.indexOf(x), x).toBeGreaterThan(ret.indexOf("<VideoStart"));
    expect(page).toContain('data-testid="video-archive-tab"');
    expect(page).not.toContain("никуда не отправляется");
    const ru = JSON.parse(readFileSync("src/messages/ru/montage.json", "utf8")) as Record<string, string>;
    expect(Object.values(ru).join(" ")).not.toContain("панель узнаёт сама");
  });

  it("captions mode in the editor: a top bar «Титры готовы» + «Скачать видео с титрами» (one click renders and downloads); no confirm, no 62 s server cap", () => {
    const ed = readFileSync("src/app/(app)/content/video/[id]/editor.tsx", "utf8");
    const ru = JSON.parse(readFileSync("src/messages/ru/montage.json", "utf8")) as Record<string, string>;
    expect(ed).toContain('data-testid="captions-download"');
    expect(ed).toContain("setWantDownload(true); startRender();");
    expect(ed).toContain("saveBlobUrl(exportState.url");
    expect(ru["montage.capBar.download"]).toBe("Скачать видео с титрами");
    expect(ru["montage.capBar.ready"]).toContain("Титры готовы");
    expect(ed).not.toContain("ConfirmDialog");
    expect(ed).toContain("wave.length / 16_000 <= VIDEO_LIMITS.maxServerSpeechSeconds");
    expect(ed).not.toMatch(/16_000 <= 62/);
    // a dropped video: attach when the file is missing, otherwise own b-roll of THIS project (09.12, P1-6) — never another project
    expect(ed).toContain("onDrop={(e) => void onEditorDrop(e)}");
    expect(ed).toContain("void addOwnMaterial(media);");
    expect(ed).not.toContain("DROPPED_PARAM");
    expect(readFileSync("src/app/api/video/projects/[id]/speech/route.ts", "utf8")).toContain("VIDEO_LIMITS.maxServerSpeechSeconds * 16_000 * 2");
  });

  it("Материалы: a «Титры» quick action on a pool video card (one click → captions-only project)", () => {
    const pg = readFileSync("src/app/(app)/content/pool/pool-grid.tsx", "utf8");
    expect(pg).toContain('data-testid="pool-captions"');
    expect(pg).toMatch(/fromAsset: c\.assetId, captionsOnly: true/);
    expect(pg).toContain("router.push(captionsOnlyHref(j.url))");
    // P2-13: a tap on the active brand does not take it off; «Без бренда» is its own button
    expect(pg).not.toContain("business: open.business === b ? null : b");
    expect(pg).toContain('data-testid="pool-no-brand"');
  });
});
