"use client";
/** Browser side of the music library: fetch a track from the private route and decode it (preview and export are the same bytes). */
import { decodeAudio, type DecodedAudio } from "./media";

export const musicUrl = (trackId: string) => `/api/video/music/${trackId}/file`;

/** Text for the status codes of the file route (the track may be deleted, or the session over). */
export function musicFetchError(status: number): string {
  if (status === 401) return "Сессия закончилась: войдите снова, чтобы загрузить трек.";
  if (status === 404) return "Трека из библиотеки больше нет: выберите другой.";
  return "Не удалось загрузить трек из библиотеки. Проверьте интернет и повторите.";
}

export async function fetchLibraryTrack(trackId: string, signal?: AbortSignal): Promise<{ audio: DecodedAudio } | { error: string }> {
  try {
    const res = await fetch(musicUrl(trackId), { credentials: "same-origin", signal });
    if (!res.ok) return { error: musicFetchError(res.status) };
    const blob = await res.blob();
    const audio = await decodeAudio(new File([blob], "track", { type: blob.type || "audio/mpeg" }));
    return audio ? { audio } : { error: "Браузер не смог прочитать этот трек. Загрузите его в другом формате (MP3 или M4A)." };
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") return { error: "" };
    return { error: musicFetchError(0) };
  }
}
