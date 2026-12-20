/**
 * Экран «Видео» (одна страница вместо start → editor → panel-publish): чистые правила, без браузера и сервера.
 * Что предложить после загрузки, как назвать этап, что делать при ошибке, где лежит ролик, что запомнить для возврата на экран.
 * Экран (`app/(app)/content/video/video-screen.tsx`) и тесты берут всё отсюда.
 */
export type ScreenKind = "video" | "photo";
export type JobMode = "captions" | "montage";

const VIDEO_EXT = /\.(mp4|mov|m4v|webm)$/iu;
const PHOTO_EXT = /\.(jpe?g|png|webp|heic|heif)$/iu;

/** Видео или фото (по типу, иначе по расширению); всё остальное экран не берёт. */
export function kindOfFile(f: { name: string; type?: string }): ScreenKind | null {
  const ty = f.type ?? "";
  if (ty.startsWith("video/") || VIDEO_EXT.test(f.name)) return "video";
  if (ty.startsWith("image/") || PHOTO_EXT.test(f.name)) return "photo";
  return null;
}

export type Offer = {
  /** одно видео → две равные карточки; несколько файлов или есть фото → «Монтаж» главный */
  layout: "single" | "multi";
  /** какая карточка выделена и стоит первой */
  primary: JobMode;
  /** «Титры к каждому» / «Титры»: есть ли что титровать (видео) */
  captions: boolean;
  /** «Монтаж» возможен (в сборку идут только видео) */
  montage: boolean;
  videos: number; photos: number;
};

/** Что предложить после загрузки. `preferred` — ссылка «Создать → …» (?mode=): только выбирает главную, когда выбор равный. */
export function offerFor(files: ReadonlyArray<{ kind: ScreenKind }>, preferred?: JobMode | null): Offer {
  const videos = files.filter((f) => f.kind === "video").length;
  const photos = files.length - videos;
  const single = files.length === 1 && videos === 1;
  return {
    layout: single ? "single" : "multi",
    primary: single ? preferred ?? "captions" : "montage",
    captions: videos > 0,
    montage: videos > 0,
    videos, photos,
  };
}

/** Какой режим выбрать сразу: одно видео → главный (титры, если не просили иное), чтобы кнопка «Сделать» была под файлом; несколько файлов или фото → пусть выберет человек. */
export function defaultMode(offer: Pick<Offer, "layout" | "primary" | "videos">): JobMode | null {
  return offer.layout === "single" && offer.videos === 1 ? offer.primary : null;
}

export type StageKey = "prepare" | "speech" | "choose" | "render" | "save" | "plaques" | "queued";
/** Какой этап показать: то, что пришло от сервера; неизвестное — «Готовлю». */
export const knownStage = (s: string | undefined | null): StageKey => (["queued", "speech", "choose", "render", "save", "plaques"] as const).find((k) => k === s) ?? "prepare";

/** «Вы следующий» / «Перед вами n»: позиция 1 = следующий. */
export const aheadOf = (position: number | undefined | null): number => Math.max(0, Math.floor(position ?? 0) - 1);

export type AdviceKey = "lost" | "noSpeech" | "time" | "restart" | "busy" | "long" | "noSound" | "forbidden" | "generic";
/** Что делать при ошибке: по тексту, который прислал сервер (его тексты не меняются, поэтому — по смыслу). Чистая. */
export function adviceFor(message: string | undefined | null): AdviceKey {
  const m = (message ?? "").toLowerCase();
  if (/потерян|lost/u.test(m)) return "lost";
  if (/нет звука/u.test(m)) return "noSound";
  if (/не нашлось речи|нет речи|не удалось распознать/u.test(m)) return "noSpeech";
  if (/отведённое время|не успели/u.test(m)) return "time";
  if (/перезапуск/u.test(m)) return "restart";
  if (/занят|уже идёт/u.test(m)) return "busy";
  if (/максимум \d+ минут|слишком длин|длиннее/u.test(m)) return "long";
  if (/недостаточно прав/u.test(m)) return "forbidden";
  return "generic";
}

/** Адрес файла для плеера и «Скачать»: у титров — материал, у монтажа — черновик ролика (его `url` ведёт в редактор, это не файл). */
export function mediaUrl(r: { assetId: string; materialId?: string; url?: string }): string {
  if (r.url?.startsWith("/api/")) return r.url;
  return `/api/pool/${r.materialId ?? r.assetId}/original`;
}

// ---- что запомнить, чтобы после закрытия вкладки экран подхватил задачу
export const JOBS_KEY = "gp-video-screen-jobs:v1";
export const LAST_BIZ_KEY = "gp-video-last-biz";
export const KEEP_MS = 3 * 3600_000;
export type StoredJob = { id: string; mode: JobMode; business: "polar" | "homestory"; name: string; at: number;
  /** титры: видео, с которого сняли речь (для подписи) */ sourceAssetId?: string };

/** Прочитать запомненные задачи: только свежие (сервер хранит итог 3 часа), только понятные записи. Чистая. */
export function readStoredJobs(raw: string | null | undefined, now = Date.now()): StoredJob[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v.filter((j): j is StoredJob => !!j && typeof j === "object" && typeof (j as StoredJob).id === "string" && ((j as StoredJob).mode === "captions" || (j as StoredJob).mode === "montage")
      && ((j as StoredJob).business === "polar" || (j as StoredJob).business === "homestory") && typeof (j as StoredJob).at === "number" && now - (j as StoredJob).at < KEEP_MS && now >= (j as StoredJob).at - 60_000)
      .map((j) => ({ id: j.id, mode: j.mode, business: j.business, name: String(j.name ?? "").slice(0, 120), at: j.at, ...(typeof j.sourceAssetId === "string" ? { sourceAssetId: j.sourceAssetId } : {}) }))
      .slice(-10);
  } catch { return []; }
}

/** Какой бизнес выбрать: запомненный, если он есть в списке, иначе первый. Чистая. */
export function pickBusiness<T extends string>(ids: readonly T[], saved: string | null | undefined): T | null {
  return ids.find((i) => i === saved) ?? ids[0] ?? null;
}

// ---- «Выложить»
export type When = { kind: "now" } | { kind: "slot" } | { kind: "custom"; iso: string | null };
/** Тело действия `approve` поста: время и площадки. «Своё» время — ISO в UTC (поле даты считает по Риге). Чистая. */
export function approveBody(when: When, platforms: readonly string[], now = new Date(), minLeadMin = 10): { ok: true; body: { action: "approve"; when: string; channels: string[]; format: "feed" } } | { ok: false; why: "noPlatform" | "noTime" | "tooSoon" } {
  if (!platforms.length) return { ok: false, why: "noPlatform" };
  let at = "now";
  if (when.kind === "slot") at = "slot";
  if (when.kind === "custom") {
    const d = when.iso ? new Date(when.iso) : null;
    if (!d || Number.isNaN(d.getTime())) return { ok: false, why: "noTime" };
    if (d.getTime() < now.getTime() + minLeadMin * 60_000 - 30_000) return { ok: false, why: "tooSoon" };
    at = d.toISOString();
  }
  return { ok: true, body: { action: "approve", when: at, channels: [...platforms], format: "feed" } };
}
