/**
 * Owner 08.12: «Хочу просто открыть редактор видео, закинуть туда свой файл и нажать кнопку про титры». The video page starts with ONE
 * drop zone; once a file is in, the first interactive elements are the drop zone and exactly two big buttons — «Сделать титры»
 * (primary) and «Смонтировать с ИИ»; everything else is below them, behind «Ещё настройки».
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }) }));
const { VideoStart } = await import("@/app/(app)/content/video/start");

const BIZ = [{ id: "homestory" as const, name: "HomeStory" }, { id: "polar" as const, name: "Polar" }];
const DEF = { style: {}, frame: { format: "9:16", fit: "cover", pan: 0.5 }, music: {} };
const props = { businesses: BIZ, defaults: { homestory: DEF, polar: DEF }, languages: { homestory: "lv" as const, polar: "lv" as const }, limits: { files: 3, mb: 300, seconds: 180 } };

/** data-testid of interactive elements (input, button, textarea, summary) in document order */
function interactive(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<(input|button|textarea|summary|select)\b([^>]*)>/g)) out.push(/data-testid="([^"]+)"/.exec(m[2])?.[1] ?? `${m[1]}`);
  return out;
}

describe("Контент → Видео: the simplest path", () => {
  it("empty page: the very first interactive element is the drop zone's file input; no button before it", () => {
    const html = renderToStaticMarkup(<VideoStart {...props} />);
    const ids = interactive(html);
    expect(ids[0]).toBe("video-input");
    expect(html.indexOf('data-testid="start-drop"')).toBeLessThan(html.indexOf('data-testid="start-more"'));
    expect(html).toContain("Перетащите видео или нажмите");
    // no big buttons until a file is in
    expect(html).not.toContain('data-testid="start-captions"');
    expect(html).not.toContain('data-testid="start-create"');
  });

  it("with a file: drop zone → «Язык видео» / «Язык титров» → «Сделать титры» (primary) → «Смонтировать с ИИ»; settings only after them", () => {
    const file = new File([new Uint8Array(10)], "reel.mov", { type: "video/quicktime" });
    const html = renderToStaticMarkup(<VideoStart {...props} initial={{ files: [file], metas: [{ duration: 71 }] }} />);
    const ids = interactive(html);
    // owner 08.12: the two languages are picked BEFORE the button (a Russian video recognised as Latvian gave garbage)
    expect(ids.slice(0, 9)).toEqual(["video-input", "video-lang-ru", "video-lang-lv", "video-lang-en", "caption-lang-pick-ru", "caption-lang-pick-lv", "caption-lang-pick-en", "start-captions", "start-create"]);
    expect(html).toMatch(/class="btn-primary[^"]*"[^>]*data-testid="start-captions"[^>]*>Сделать титры</);
    expect(html).toMatch(/data-testid="start-create"[^>]*>Смонтировать с ИИ</);
    // brief, scenario, style cards, «Вручную» are all behind «Ещё настройки», below the buttons
    const more = html.indexOf('data-testid="start-more"');
    for (const id of ["start-brief", "start-script", "start-style-homestory", "start-manual", "start-preview"]) {
      const at = html.indexOf(`data-testid="${id}"`);
      if (at >= 0) expect(at, id).toBeGreaterThan(more);
    }
    expect(html.indexOf('data-testid="start-captions"')).toBeLessThan(more);
    // business pill (scope «Все») and both languages preselected by brand (LV); captions = the speech until changed
    expect(html).toContain('data-testid="start-biz"');
    expect(html).toMatch(/aria-checked="true"[^>]*data-testid="video-lang-lv"/);
    expect(html).toMatch(/aria-checked="true"[^>]*data-testid="caption-lang-pick-lv"/);
  });

  it("one business in the header scope: no business picker, just its name", () => {
    const file = new File([new Uint8Array(10)], "a.mp4", { type: "video/mp4" });
    const html = renderToStaticMarkup(<VideoStart {...props} businesses={[BIZ[1]]} initial={{ files: [file], metas: [{ duration: 20 }] }} />);
    expect(html).not.toContain('data-testid="start-biz"');
    expect(html).toContain('data-testid="start-biz-one"');
    expect(interactive(html).slice(0, 9)).toEqual(["video-input", "video-lang-ru", "video-lang-lv", "video-lang-en", "caption-lang-pick-ru", "caption-lang-pick-lv", "caption-lang-pick-en", "start-captions", "start-create"]);
  });

  it("the page puts the start block first; «Ролик из видео в боте», music and projects come after it", () => {
    const page = readFileSync("src/app/(app)/content/video/page.tsx", "utf8");
    const ret = page.slice(page.indexOf("return ("));
    expect(ret.indexOf("<VideoStart")).toBeGreaterThan(0);
    for (const x of ["<FromMaterials", 'data-testid="video-music"', "<h2"]) expect(ret.indexOf(x), x).toBeGreaterThan(ret.indexOf("<VideoStart"));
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
    expect(ed).toContain("wave.length / 16_000 <= VIDEO_LIMITS.maxSpeechSeconds");
    expect(ed).not.toMatch(/16_000 <= 62/);
    // a dropped video: attach when the file is missing, otherwise own b-roll of THIS project (09.12, P1-6) — never another project
    expect(ed).toContain("onDrop={(e) => void onEditorDrop(e)}");
    expect(ed).toContain("void addOwnMaterial(media);");
    expect(ed).not.toContain("DROPPED_PARAM");
    expect(readFileSync("src/app/api/video/projects/[id]/speech/route.ts", "utf8")).toContain("VIDEO_LIMITS.maxSpeechSeconds * 16_000 * 2");
  });

  it("Материалы: a «Титры» quick action on a pool video card (one click → captions-only project)", () => {
    const pg = readFileSync("src/app/(app)/content/pool/pool-grid.tsx", "utf8");
    expect(pg).toContain('data-testid="pool-captions"');
    expect(pg).toMatch(/fromAsset: c\.assetId, captionsOnly: true/);
    expect(pg).toContain("router.push(captionsOnlyHref(j.url))");
  });
});
