"use client";
/**
 * Owner 13.12: «это всё должно быть автоматизировано и само пониматься» — every picked video is listened to on the server and its label says
 * what it is: «говорят: «Kā tu?…»» (spoken pieces and captions come from it) or «без речи → подсъём» (only the picture). One tap turns it over
 * (говорят ↔ только картинка); no «Сделать основным». Used by «Новый ролик» (start.tsx) and «Реализовать» (realise-screen.tsx).
 */
import { useEffect, useMemo, useState } from "react";
import clsx from "clsx";
import { t } from "@/i18n";
import { api } from "@/lib/api-client";
import { listenOnce } from "./listen-poll";
import type { ScreenHearing } from "@/lib/video-editor/listen";
import type { ItemRole } from "@/lib/video-editor/new-video";
import { majorityLanguage } from "@/lib/video-editor/short-plan";

type Lang = "lv" | "ru" | "en";
export type Listening = { heard: Record<string, ScreenHearing>; done: number; total: number; busy: boolean };

/**
 * The server's hearing of these pool videos (material ids), asked again every 3 s while some are being listened to. `lang`: «Язык видео».
 * Device files are not on the server yet: they are listened to by the build.
 */
export function useListening(business: string, materialIds: readonly string[], lang: Lang | null, enabled = true): Listening {
  const key = materialIds.join(",");
  const [state, setState] = useState<{ for: string; heard: Record<string, ScreenHearing>; done: number; total: number; retrying?: boolean }>({ for: "", heard: {}, done: 0, total: 0 });
  useEffect(() => {
    if (!enabled || !key || (business !== "polar" && business !== "homestory")) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const forKey = `${business}|${key}|${lang}`;
    void listenOnce<{ clips: Record<string, ScreenHearing>; done: number; total: number }>({
      ask: () => api("/api/video/listen", { method: "POST", body: { business, materialIds: key.split(","), ...(lang ? { speechLanguage: lang } : {}) } }),
      onAnswer: (r) => { setState({ for: forKey, heard: r.clips, done: r.done, total: r.total }); return Object.values(r.clips).some((c) => c.state === "listening"); },
      onFail: ({ retrying, gaveUp }) => {
        // a failed answer is not the end: keep asking (the server goes on listening) and keep «слушаю…»; only after the whole budget is every clip «послушаю при сборке»
        if (gaveUp) setState({ for: forKey, heard: Object.fromEntries(key.split(",").map((id) => [id, { state: "later", reason: "pending", quote: "", words: 0, language: null } as ScreenHearing])), done: 0, total: 0 });
        else if (retrying) setState((s) => ({ ...(s.for === forKey ? s : { for: forKey, heard: {}, done: 0, total: 0 }), retrying: true }));
      },
      setTimer: (fn, ms) => { timer = setTimeout(fn, ms); return timer; },
      isLive: () => live,
    }, { failures: 0, since: null });
    return () => { live = false; if (timer) clearTimeout(timer); };
  }, [business, key, lang, enabled]);
  const fresh = state.for === `${business}|${key}|${lang}`;
  return useMemo(() => {
    const heard = fresh ? state.heard : {};
    return { heard, done: fresh ? state.done : 0, total: materialIds.length, busy: !!(fresh && state.retrying) || Object.values(heard).some((c) => c.state === "listening") };
  }, [fresh, state, materialIds.length]);
}

/**
 * The language people speak in these clips, from the server's listening (the talking ones, weighted by their words); null until it is known.
 * «Язык видео» the person did not touch follows it (live 13.12: Russian speech, LV forced by the brand default → a 12 s plan).
 */
export function heardLanguage(heard: Record<string, ScreenHearing>, ids: readonly string[]): Lang | null {
  return majorityLanguage(ids.map((id) => heard[id]).filter((h): h is ScreenHearing => !!h && h.state === "speaking").map((h) => ({ language: h.language, words: h.words })));
}

/** The label of one clip (what the system decided, or the person's own pick). */
export function roleText(r: ItemRole, heard: ScreenHearing | null | undefined, o: { device?: boolean } = {}): string {
  // the same label in every mode (owner 13.12): whole or cut only changes whether pieces are cut, never where the speech comes from
  if (r.mine) return r.role === "speaking" ? t("montage.roles.mineTalks") : t("montage.roles.mineBroll");
  if (!heard) return o.device ? t("montage.roles.later") : t("montage.roles.listening");
  if (heard.state === "listening") return t("montage.roles.listening");
  if (heard.state === "later") return t("montage.roles.later");
  if (heard.state === "speaking") return heard.quote ? t("montage.roles.talks", { quote: heard.quote }) : t("montage.roles.talksPlain");
  switch (heard.reason) {
    case "few_words": return t("montage.roles.brollFew");
    case "noise": return t("montage.roles.brollNoise");
    case "short": return t("montage.roles.brollShort");
    case "no_audio": return t("montage.roles.brollNoSound");
    default: return t("montage.roles.broll");
  }
}

/** The tappable label (every mode): dark = talks, light = only the picture, dashed = not heard yet. */
export function RoleChip({ name, role, heard, device, disabled, onFlip, testId }: {
  name: string; role: ItemRole; heard?: ScreenHearing | null; device?: boolean; disabled?: boolean; onFlip: () => void; testId?: string;
}) {
  const text = roleText(role, heard, { device });
  return (
    <button type="button" disabled={disabled} onClick={onFlip} aria-pressed={role.role === "speaking"} aria-label={t("montage.roles.tapAria", { name, what: text })}
      data-testid={testId ?? "clip-role"} data-role={role.role ?? "unknown"} data-mine={role.mine ? "" : undefined}
      className={clsx("chip min-h-[36px] max-w-[46%] shrink-0 truncate border px-2.5 text-xs font-semibold sm:max-w-[60%]",
        role.role === "speaking" ? "border-ink bg-ink text-white" : role.role === "broll" ? "border-line bg-white text-muted" : "border-dashed border-line bg-white text-muted")}>
      <span className="truncate">{text}</span>
    </button>
  );
}
