/**
 * Health of the own Bot API server (M1-7): reachability and the volume (alert at 80 %, the volume holds the files until the worker has
 * confirmed the storage write). Does nothing on the cloud API. The status is also shown on /content/pool → «Бот».
 */
import { getMe, localApi } from "../telegram";
import { env } from "../env";
import { alertFailure } from "../tgpult/alerts";

export const VOLUME_ALERT_PCT = 80;
export type BotApiStatus =
  | { mode: "cloud" }
  | { mode: "local"; reachable: boolean; username?: string | null; volume: { usedPct: number; free: number; total: number; files: number } | null; problem: string | null };

let fetchImpl: typeof fetch = (...a) => fetch(...a);
export function setBotApiHealthFetch(f: typeof fetch) { fetchImpl = f; }

export async function botApiStatus(): Promise<BotApiStatus> {
  if (!localApi()) return { mode: "cloud" };
  const e = env();
  let reachable = false, username: string | null = null, problem: string | null = null;
  try { const me = await getMe(); reachable = true; username = me.username ?? null; } catch (err) { problem = `Bot API server не отвечает: ${(err as Error).message}`; }
  let volume: { usedPct: number; free: number; total: number; files: number } | null = null;
  if (e.TELEGRAM_FILE_SERVICE_URL) {
    try {
      const res = await fetchImpl(`${e.TELEGRAM_FILE_SERVICE_URL.replace(/\/+$/, "")}/health`, { headers: { authorization: `Bearer ${e.TELEGRAM_FILE_SERVICE_TOKEN ?? ""}` } });
      if (!res.ok) throw new Error(String(res.status));
      const j = (await res.json()) as { usedPct: number; free: number; total: number; files: number };
      volume = { usedPct: j.usedPct, free: j.free, total: j.total, files: j.files };
    } catch (err) { problem ??= `Файловая служба Bot API не отвечает: ${(err as Error).message}`; }
  }
  return { mode: "local", reachable, username, volume, problem };
}

/** The scheduled check: an alert to the owner (deduplicated per day) when the server is down or the volume is over 80 %. */
export async function checkBotApiHealth(now = new Date()): Promise<BotApiStatus> {
  const s = await botApiStatus();
  if (s.mode !== "local") return s;
  const day = now.toISOString().slice(0, 10);
  if (s.problem) await alertFailure({ title: "Свой Bot API сервер недоступен", body: `${s.problem}. Файлы больше 20 МБ не принимаются. План отката: docs/runbooks/telegram-bot-api.md`, dedupeKey: `botapi-down:${day}` });
  else if (s.volume && s.volume.usedPct >= VOLUME_ALERT_PCT) {
    await alertFailure({ title: `Диск Bot API сервера занят на ${Math.round(s.volume.usedPct)}%`, body: "Файлы удаляются после подтверждённой записи в хранилище; если они копятся, воркер не справляется или хранилище недоступно. Увеличьте volume или проверьте воркер.", dedupeKey: `botapi-volume:${day}` });
  }
  return s;
}
