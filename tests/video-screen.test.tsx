/**
 * Экран «Видео»: чистые правила (что предложить, как назвать ошибку, что запомнить), отрисовка пустого экрана (только «Бросьте видео
 * сюда» и выбор бизнеса), ожидание (скелетон, настоящий этап и процент, место в очереди), готово (плеер + «Скачать» / «Поправить» /
 * «Выложить»), ошибка (что случилось и что делать), плюс «Видео» в меню и на главной.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { adviceFor, aheadOf, approveBody, defaultMode, kindOfFile, knownStage, mediaUrl, offerFor, pickBusiness, readStoredJobs, JOBS_KEY } from "@/lib/video-editor/video-screen";
import { defaultPlatforms } from "@/lib/video-editor/video-publish";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }) }));
const { VideoScreen, JobCard, ModeCard } = await import("@/app/(app)/content/video/video-screen");
const { VideoHomeCard } = await import("@/components/today/video-card");
const { CREATE_ACTIONS_V2, ALL_SECTIONS, CONTENT_TABS } = await import("@/components/nav-config");

describe("что предложить после загрузки", () => {
  it("defaultMode: одно видео → сразу главный режим, иначе выбор за человеком", () => {
    expect(defaultMode(offerFor([{ kind: "video" }]))).toBe("captions");
    expect(defaultMode(offerFor([{ kind: "video" }], "montage"))).toBe("montage");
    expect(defaultMode(offerFor([{ kind: "video" }, { kind: "video" }]))).toBeNull();
    expect(defaultMode(offerFor([{ kind: "video" }, { kind: "photo" }]))).toBeNull();
    expect(defaultMode(offerFor([{ kind: "photo" }]))).toBeNull();
    expect(defaultMode(offerFor([]))).toBeNull();
  });
  it("одно видео: две равные карточки, «Титры» первой; ссылка ?mode=montage ставит «Монтаж» первым", () => {
    const o = offerFor([{ kind: "video" }]);
    expect(o).toMatchObject({ layout: "single", primary: "captions", captions: true, montage: true });
    expect(offerFor([{ kind: "video" }], "montage").primary).toBe("montage");
  });
  it("несколько файлов или есть фото: «Монтаж» главный, как бы ни просила ссылка", () => {
    expect(offerFor([{ kind: "video" }, { kind: "video" }], "captions")).toMatchObject({ layout: "multi", primary: "montage", videos: 2 });
    expect(offerFor([{ kind: "video" }, { kind: "photo" }])).toMatchObject({ layout: "multi", primary: "montage", videos: 1, photos: 1 });
  });
  it("только фото: делать нечего (ни титров, ни монтажа)", () => {
    expect(offerFor([{ kind: "photo" }, { kind: "photo" }])).toMatchObject({ captions: false, montage: false, videos: 0, photos: 2 });
  });
  it("видео и фото узнаются по типу и по расширению; остальное экран не берёт", () => {
    expect(kindOfFile({ name: "a.MOV", type: "" })).toBe("video");
    expect(kindOfFile({ name: "a.jpg", type: "image/jpeg" })).toBe("photo");
    expect(kindOfFile({ name: "IMG_1.HEIC", type: "" })).toBe("photo");
    expect(kindOfFile({ name: "doc.pdf", type: "application/pdf" })).toBeNull();
  });
});

describe("ожидание и ошибки говорят правду", () => {
  it("этап — только известный, иначе «Готовлю»; позиция 1 = следующий", () => {
    expect(knownStage("speech")).toBe("speech");
    expect(knownStage("что-то новое")).toBe("prepare");
    expect([aheadOf(undefined), aheadOf(1), aheadOf(3)]).toEqual([0, 0, 2]);
  });
  it("каждая ошибка сервера получает понятное «что делать»", () => {
    expect(adviceFor("Файл «a.mp4» потерян — пришлите видео заново.")).toBe("lost");
    expect(adviceFor("В видео нет звука — титры делать не из чего.")).toBe("noSound");
    expect(adviceFor("В видео не нашлось речи — титры делать не из чего.")).toBe("noSpeech");
    expect(adviceFor("Не успели за отведённое время — попробуйте ещё раз.")).toBe("time");
    expect(adviceFor("Задача не найдена (сервер перезапускался?). Запустите ещё раз.")).toBe("restart");
    expect(adviceFor("Видео 700 с: для титров максимум 10 минут.")).toBe("long");
    expect(adviceFor("Что-то странное")).toBe("generic");
    expect(adviceFor(undefined)).toBe("generic");
  });
  it("файл ролика: у титров — материал, у монтажа — черновик (его url ведёт в редактор, это не файл)", () => {
    expect(mediaUrl({ assetId: "a", materialId: "m", url: "/api/pool/m/original" })).toBe("/api/pool/m/original");
    expect(mediaUrl({ assetId: "a", url: "/content/video/p?source=a" })).toBe("/api/pool/a/original");
  });
  it("после закрытия вкладки: только свежие задачи этого браузера, мусор отбрасывается", () => {
    const now = Date.now();
    const ok = { id: "j1", mode: "captions", business: "polar", name: "a.mp4", at: now - 60_000 };
    const raw = JSON.stringify([ok, { ...ok, id: "old", at: now - 4 * 3600_000 }, { id: "x" }, { ...ok, id: "bad", mode: "other" }]);
    expect(readStoredJobs(raw, now).map((j) => j.id)).toEqual(["j1"]);
    expect(readStoredJobs("не json", now)).toEqual([]);
    expect(readStoredJobs(null, now)).toEqual([]);
    expect(JOBS_KEY).toContain("video");
  });
  it("бизнес: запомненный, иначе первый", () => {
    expect(pickBusiness(["polar", "homestory"], "homestory")).toBe("homestory");
    expect(pickBusiness(["polar", "homestory"], "nope")).toBe("polar");
    expect(pickBusiness([], "polar")).toBeNull();
  });
});

describe("«Выложить»: что уходит на публикацию", () => {
  const now = new Date("2026-12-19T10:00:00Z");
  it("нужна хотя бы одна сеть", () => expect(approveBody({ kind: "now" }, [], now)).toEqual({ ok: false, why: "noPlatform" }));
  it("«Сейчас» и «ближайший слот» уходят как есть, сети — как отмечены", () => {
    expect(approveBody({ kind: "now" }, ["instagram", "facebook"], now)).toEqual({ ok: true, body: { action: "approve", when: "now", channels: ["instagram", "facebook"], format: "feed" } });
    expect(approveBody({ kind: "slot" }, ["instagram"], now)).toMatchObject({ ok: true, body: { when: "slot" } });
  });
  it("своё время: нужно выбрать и не раньше чем через 10 минут", () => {
    expect(approveBody({ kind: "custom", iso: null }, ["instagram"], now)).toEqual({ ok: false, why: "noTime" });
    expect(approveBody({ kind: "custom", iso: "2026-12-19T10:05:00Z" }, ["instagram"], now)).toEqual({ ok: false, why: "tooSoon" });
    expect(approveBody({ kind: "custom", iso: "2026-12-19T12:00:00Z" }, ["instagram"], now)).toMatchObject({ ok: true, body: { when: "2026-12-19T12:00:00.000Z" } });
  });
  it("по умолчанию отмечены ВСЕ подключённые сети, неподключённые — никогда", () => {
    expect(defaultPlatforms([{ id: "instagram", connected: true, handle: "@a" }, { id: "facebook", connected: true, handle: null }])).toEqual(["instagram", "facebook"]);
    expect(defaultPlatforms([{ id: "instagram", connected: true, handle: null }, { id: "facebook", connected: false, handle: null }])).toEqual(["instagram"]);
    expect(defaultPlatforms([{ id: "instagram", connected: false, handle: null }, { id: "facebook", connected: false, handle: null }])).toEqual([]);
  });
});

const BIZ = [{ id: "polar" as const, name: "Polar" }, { id: "homestory" as const, name: "HomeStory" }];
const interactive = (html: string) => Array.from(html.matchAll(/<(input|button|textarea|summary|select)\b([^>]*)>/g)).map((m) => /data-testid="([^"]+)"/.exec(m[2])?.[1] ?? m[1]);

describe("экран: старт", () => {
  it("сверху большая зона «Бросьте видео сюда»; кроме выбора бизнеса ничего: ни ролей, ни стиля, ни языка", () => {
    const html = renderToStaticMarkup(<VideoScreen businesses={BIZ} languages={{ polar: "lv", homestory: "ru" }} />);
    expect(html).toContain("Бросьте видео сюда");
    expect(html).toContain('data-testid="video-drop"');
    expect(interactive(html)).toEqual(["video-biz-polar", "video-biz-homestory", "video-input", "video-drop"]);
    for (const x of ["Дополнительно", "Основное видео", "Стиль монтажа", "Язык титров", "только титры"]) expect(html).not.toContain(x);
    expect(html).not.toContain('data-testid="video-choose"');
  });
  it("один бизнес: даже выбора нет, только зона", () => {
    const html = renderToStaticMarkup(<VideoScreen businesses={[BIZ[0]]} />);
    expect(interactive(html)).toEqual(["video-input", "video-drop"]);
  });
  it("карточки режимов: крупные, у нескольких файлов «Монтаж» отмечен как лучший, титры — «к каждому»", () => {
    const one = renderToStaticMarkup(<><ModeCard mode="captions" multi={false} best={false} active={false} onPick={() => undefined} /><ModeCard mode="montage" multi={false} best={false} active={false} onPick={() => undefined} /></>);
    expect(one).toContain("Добавить подписи к готовому видео");
    expect(one).toContain("Сделать ролик с плашками и музыкой");
    const many = renderToStaticMarkup(<><ModeCard mode="montage" multi best active={false} onPick={() => undefined} /><ModeCard mode="captions" multi best={false} active={false} onPick={() => undefined} /></>);
    expect(many).toContain("Лучше всего подходит");
    expect(many).toContain("Титры к каждому");
    expect(one).toMatch(/min-h-\[120px\]/);
  });
});

const row = { id: "j", mode: "captions" as const, business: "polar" as const, name: "talk.mp4", at: Date.now() };
const noop = () => undefined;
const card = (job: Parameters<typeof JobCard>[0]["job"]) => renderToStaticMarkup(<JobCard job={job} canRetry onRetry={noop} onDismiss={noop} onFix={noop} fixing={false} onPublish={noop} />);

describe("экран: ожидание, готово, ошибка", () => {
  it("ожидание: скелетон, настоящий этап и процент задачи, вкладку можно закрыть", () => {
    const html = card({ ...row, view: { id: "j", mode: "captions", status: "working", stage: "speech", percent: 31, elapsedSec: 12 } });
    expect(html).toContain('data-testid="video-working"');
    expect(html).toContain("animate-pulse");
    expect(html).toContain("Слушаю речь");
    expect(html).toContain("31%");
    expect(html).toContain('aria-valuenow="31"');
    expect(html).toContain("Вкладку можно закрыть");
  });
  it("в очереди: честно пишет, сколько впереди, и не рисует процент", () => {
    const html = card({ ...row, view: { id: "j", mode: "captions", status: "queued", stage: "queued", percent: 0, position: 3, elapsedSec: 0 } });
    expect(html).toContain("Перед вами в очереди: 2");
    expect(html).not.toContain('data-testid="video-percent"');
    expect(card({ ...row, view: { id: "j", mode: "captions", status: "queued", stage: "queued", percent: 0, position: 1, elapsedSec: 0 } })).toContain("Вы следующий");
  });
  it("до первого ответа сервера: «Готовлю видео», без выдуманного процента", () => {
    const html = card(row);
    expect(html).toContain("Готовлю видео");
  });
  it("готово: плеер с роликом и три кнопки «Скачать», «Поправить», «Выложить»", () => {
    const html = card({ ...row, view: { id: "j", mode: "captions", status: "done", stage: "save", percent: 100, elapsedSec: 90, result: { assetId: "a1", materialId: "m1", url: "/api/pool/m1/original", seconds: 41.6, words: 88 } } });
    expect(html).toContain('<video src="/api/pool/m1/original"');
    expect(html).toContain("Длина 42 с · слов в титрах: 88");
    expect(interactive(html)).toEqual(["video-fix", "video-publish"]);
    expect(html).toMatch(/<a href="\/api\/pool\/m1\/original" download[^>]*data-testid="video-download"[^>]*>Скачать</);
    expect(html).toContain(">Поправить<");
    expect(html).toContain(">Выложить<");
  });
  it("монтаж готов: плеер берёт черновик, а не адрес редактора", () => {
    const html = card({ ...row, mode: "montage", view: { id: "j", mode: "montage", status: "done", stage: "save", percent: 100, elapsedSec: 90, result: { assetId: "a9", url: "/content/video/p9?source=a9", seconds: 30, words: 0, projectId: "p9" } } });
    expect(html).toContain('<video src="/api/pool/a9/original"');
    expect(html).not.toContain("слов в титрах");
  });
  it("ошибка: слова сервера + что делать + «Попробовать ещё раз» (если можно повторить)", () => {
    const html = card({ ...row, view: { id: "j", mode: "captions", status: "failed", stage: "speech", percent: 20, elapsedSec: 30, error: "В видео не нашлось речи — титры делать не из чего." } });
    expect(html).toContain("В видео не нашлось речи");
    expect(html).toContain("Попробуйте видео, где слышно голос");
    expect(html).toContain('data-testid="video-retry"');
    const gone = renderToStaticMarkup(<JobCard job={{ ...row, failed: "Задача не найдена (сервер перезапускался?). Запустите ещё раз." }} canRetry={false} onRetry={noop} onDismiss={noop} onFix={noop} fixing={false} onPublish={noop} />);
    expect(gone).toContain("Запустите её ещё раз, файлы сохранены");
    expect(gone).not.toContain('data-testid="video-retry"');
    expect(gone).toContain('data-testid="video-dismiss"');
  });
});

describe("«Видео» в меню и на главной", () => {
  it("один пункт «Видео» в «+ Создать», вкладке «Контент» и «Все разделы»; титры и монтаж выбираются на экране", () => {
    expect(CREATE_ACTIONS_V2.filter((a) => a.href.startsWith("/content/video")).map((a) => [a.href, a.label])).toEqual([["/content/video", "Видео"]]);
    expect(CONTENT_TABS.find((x) => x.href === "/content/video")!.label).toBe("Видео");
    const rows = ALL_SECTIONS.flatMap((s) => s.rows).filter((r) => r.href === "/content/video");
    expect(rows.map((r) => r.label)).toEqual(["Видео"]);
  });
  it("на главной — крупная карточка-ссылка на экран", () => {
    const html = renderToStaticMarkup(<VideoHomeCard />);
    expect(html).toContain('href="/content/video"');
    expect(html).toContain("Бросьте видео — получите готовый ролик с титрами");
  });
  it("главная показывает карточку всем, кто может делать видео (во всех трёх видах главной)", () => {
    const src = readFileSync("src/app/(app)/page.tsx", "utf8");
    expect((src.match(/\{videoCard\}/g) ?? []).length).toBe(2);
    expect(src).toContain("videoCardQuiet");
    expect(src).toContain('"content.video"');
  });
});
