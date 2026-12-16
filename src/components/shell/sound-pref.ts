/** «Звук» for new inbound messages while the panel is open: a per-browser choice (localStorage), on by default. */
import { t } from "@/i18n";

const KEY = "gp.sound.muted";
export const SOUND_EVENT = "gp:sound-pref";
export const soundMuted = (): boolean => { try { return localStorage.getItem(KEY) === "1"; } catch { return false; } };
export function setSoundMuted(v: boolean): void {
  try { localStorage.setItem(KEY, v ? "1" : "0"); } catch { /* private mode */ }
  window.dispatchEvent(new Event(SOUND_EVENT));
}
/** A short two-note chime on WebAudio (no file). Silent when the browser has not allowed audio yet. */
export function playChime(): void {
  try {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    const t0 = ctx.currentTime;
    [[880, 0], [1175, 0.14]].forEach(([f, d]) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = "sine"; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t0 + d); g.gain.exponentialRampToValueAtTime(0.18, t0 + d + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.28);
      o.connect(g).connect(ctx.destination); o.start(t0 + d); o.stop(t0 + d + 0.3);
    });
    window.setTimeout(() => void ctx.close(), 800);
  } catch { /* blocked until the first tap */ }
}
/** Pure: the title with the counter in front; the previous counter is replaced, 0 removes it. */
export function titleWithCount(title: string, n: number, inboxPath: boolean): string {
  const bare = title.replace(/^\(\d+\+?\)\s+/, "");
  const base = inboxPath && !bare.includes(" · ") ? `${t("push.tab.inbox")} · ${bare}` : bare;
  return n > 0 ? `(${n > 99 ? "99+" : n}) ${base}` : base;
}
