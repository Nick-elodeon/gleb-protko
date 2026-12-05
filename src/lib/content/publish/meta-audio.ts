/**
 * Instagram Audio API (Meta docs: developers.facebook.com/docs/instagram-platform/content-publishing/audio-api).
 *
 * - `GET /ig_audio?audio_type=music|original_sound&user_id=<ig user>[&search_query=…]` — the catalog (no query = trending);
 * - `GET /{ig_audio_id}?user_id=…` — metadata of one sound;
 * - `POST /{ig-user-id}/media` with `media_type=REELS` + `audio_configuration={"audio_id":…,"audio_volume":0-100,"video_volume":0-100}`.
 * Works only with Facebook Login (not «Instagram API with Instagram Login»); the app needs `instagram_basic` and
 * `instagram_content_publish` (the same scopes as publishing). The catalog is the part licensed for third-party apps: it may
 * differ from the app. Reel previews with attached audio are not supported by the API; carousels and photos cannot take audio.
 * Tokens are used in memory only; every error is mapped to a Russian text here.
 */
import { z } from "zod";
import * as ig from "@/lib/instagram";

export const AUDIO_NO_ACCESS = "Нет доступа к библиотеке звуков Meta";

/** What a post stores in `videoOptions.metaAudio`. */
export const MetaAudioSchema = z.object({
  id: z.string().regex(/^\d{1,30}$/u, "audio id"),
  title: z.string().max(200),
  artist: z.string().max(200).optional(),
  type: z.enum(["music", "original_sound"]).optional(),
  /** `audio_volume` 0–100 (Meta default 100) */
  audioVolume: z.number().int().min(0).max(100).optional(),
  /** `video_volume`, the volume of the video's own sound, 0–100 (Meta default 100) */
  videoVolume: z.number().int().min(0).max(100).optional(),
  /** The person agreed: if Meta refuses the track, publish the Reel without music. Off = the publication stops and says why. */
  fallbackWithoutAudio: z.boolean().optional(),
});
export type MetaAudio = z.infer<typeof MetaAudioSchema>;

/** The exact `audio_configuration` value (a JSON string) as the docs show it; volumes only when set. */
export function buildAudioConfiguration(a: Pick<MetaAudio, "id" | "audioVolume" | "videoVolume">): string {
  return JSON.stringify({
    audio_id: a.id,
    ...(a.audioVolume !== undefined ? { audio_volume: a.audioVolume } : {}),
    ...(a.videoVolume !== undefined ? { video_volume: a.videoVolume } : {}),
  });
}

export type AudioProblem = "permission" | "token" | "rate" | "not_found" | "unavailable" | "network" | "login_mode" | "unknown";
export class MetaAudioError extends Error {
  readonly httpStatus: number;
  readonly extra: { code: string };
  constructor(message: string, public problem: AudioProblem) {
    super(message);
    this.name = "MetaAudioError";
    this.httpStatus = problem === "permission" ? 403 : problem === "token" ? 409 : problem === "rate" ? 429 : problem === "not_found" ? 404 : problem === "login_mode" ? 409 : 502;
    this.extra = { code: `audio_${problem}` };
  }
}

const PERMISSION = (c?: number) => c === 10 || c === 3 || (c !== undefined && c >= 200 && c <= 299);
const PERMISSION_TEXT = /permission|not authori[sz]ed|capabilit|does not have access|requires/iu;

/** Meta error → Russian message + kind. `e` is an `IgError` or whatever `fetch` threw. */
export function mapAudioError(e: unknown): MetaAudioError {
  if (e instanceof MetaAudioError) return e;
  if (e instanceof ig.IgError) {
    const c = e.code;
    if (c === 190 || c === 102 || c === 463 || c === 467) return new MetaAudioError("Токен Instagram недействителен или истёк: подключите аккаунт заново.", "token");
    if (PERMISSION(c) || (c === 100 && PERMISSION_TEXT.test(e.message))) return new MetaAudioError(`${AUDIO_NO_ACCESS}. Проверьте права приложения (instagram_basic, instagram_content_publish) и вход через Facebook.`, "permission");
    if (c === 4 || c === 17 || c === 32 || c === 613) return new MetaAudioError("Meta ограничила число запросов: подождите несколько минут.", "rate");
    if (c === 100 || c === 803) return new MetaAudioError("Meta не нашла этот трек: выберите другой.", "not_found");
    if (e.transient || c === 1 || c === 2) return new MetaAudioError("Библиотека звуков Meta временно недоступна. Повторите чуть позже.", "unavailable");
    return new MetaAudioError("Meta не вернула звуки. Повторите позже или опубликуйте без музыки.", "unknown");
  }
  return new MetaAudioError("Нет связи с Meta (сеть не ответила вовремя). Повторите.", "network");
}

/** A failed container creation that is about the chosen sound (not the video): permission, unknown sound, unusable audio config. */
export function isAudioContainerError(e: unknown): boolean {
  if (!(e instanceof ig.IgError)) return false;
  if (PERMISSION(e.code)) return true;
  return /audio|sound|music/iu.test(e.message);
}

export type AudioItem = { id: string; title: string; artist: string | null; durationMs: number | null; type: "music" | "original_sound"; previewUrl: string | null; artwork: string | null; username: string | null };

type RawAudio = { audio_id?: string; id?: string; title?: string; display_artist?: string; duration_in_ms?: number; audio_type?: string; download_url?: string; cover_artwork_thumbnail_uri?: string; cover_artwork_thumbnail_url?: string; ig_username?: string };
const toItem = (r: RawAudio, fallbackType: AudioItem["type"]): AudioItem | null => {
  const id = String(r.audio_id ?? r.id ?? "");
  if (!/^\d{1,30}$/u.test(id)) return null;
  const https = (u?: string) => (u && /^https:\/\//iu.test(u) ? u : null);
  return {
    id, title: (r.title ?? "Без названия").slice(0, 200), artist: r.display_artist ? r.display_artist.slice(0, 200) : null,
    durationMs: typeof r.duration_in_ms === "number" ? r.duration_in_ms : null, type: r.audio_type === "original_sound" ? "original_sound" : r.audio_type === "music" ? "music" : fallbackType,
    previewUrl: https(r.download_url), artwork: https(r.cover_artwork_thumbnail_uri ?? r.cover_artwork_thumbnail_url), username: r.ig_username ?? null,
  };
};

const TIMEOUT_MS = 15_000;

/** Search the catalog; without `query` Meta returns trending sounds. Needs Facebook Login (`conn.mode === "facebook"`). */
export async function searchMetaAudio(conn: ig.IgConn, o: { type: "music" | "original_sound"; query?: string }): Promise<AudioItem[]> {
  if (conn.mode !== "facebook") throw new MetaAudioError("Музыка Instagram доступна только при подключении через Facebook.", "login_mode");
  const q = o.query?.trim().slice(0, 100);
  try {
    const r = await ig.graph<{ audio?: RawAudio[]; data?: RawAudio[] }>(conn, "GET", "ig_audio", { audio_type: o.type, user_id: conn.igUserId, ...(q ? { search_query: q } : {}) }, { timeoutMs: TIMEOUT_MS });
    return (r.audio ?? r.data ?? []).map((x) => toItem(x, o.type)).filter((x): x is AudioItem => !!x).slice(0, 50);
  } catch (e) { throw mapAudioError(e); }
}

/** Metadata of one sound (title, artist, fresh preview URL). */
export async function getMetaAudio(conn: ig.IgConn, id: string): Promise<AudioItem> {
  if (conn.mode !== "facebook") throw new MetaAudioError("Музыка Instagram доступна только при подключении через Facebook.", "login_mode");
  if (!/^\d{1,30}$/u.test(id)) throw new MetaAudioError("Meta не нашла этот трек: выберите другой.", "not_found");
  try {
    const r = await ig.graph<RawAudio>(conn, "GET", id, { user_id: conn.igUserId }, { timeoutMs: TIMEOUT_MS });
    const it = toItem({ ...r, audio_id: r.audio_id ?? id }, "music");
    if (!it) throw new MetaAudioError("Meta не нашла этот трек: выберите другой.", "not_found");
    return it;
  } catch (e) { throw mapAudioError(e); }
}

/** Text for the failed delivery when Meta did not accept the track and the person did not agree to publish without it. */
export const audioRefusedText = (e: unknown) =>
  `${mapAudioError(e).message} Reels не опубликован: выберите другой трек, уберите музыку или разрешите публикацию без музыки и согласуйте пост заново.`;
