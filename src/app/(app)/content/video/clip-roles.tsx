"use client";
/**
 * Owner 13.12 (second pass): «вот это основное видео (речь), остальное — картинка» — each clip has ONE plain toggle «Основное · речь» /
 * «Подсъём», decided at once (first clip / the preselected main = «Основное») and set by the brief («за основу IMG_2454»). Listening is only a
 * quiet hint under the name. Used by «Новый ролик» (start.tsx) and «Реализовать» (realise-screen.tsx).
 */
import { useEffect, useMemo, useState } from "react";
import clsx from "clsx";
import { t } from "@/i18n";
import { api } from "@/lib/api-client";
import { listenOnce } from "./listen-poll";
import type { ScreenHearing } from "@/lib/video-editor/listen";
import type { ClipRole } from "@/lib/video-editor/listen";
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

/** Listening has finished and heard no speech in the clip. */
export const heardNoSpeech = (heard: ScreenHearing | null | undefined) => !!heard && !["speaking", "listening", "later"].includes(heard.state);

/** The quiet hint under a clip's name: what was heard, or nothing (never «слушаю…»: nothing waits on listening). */
export function hearingHint(heard: ScreenHearing | null | undefined): string {
  if (!heard || heard.state === "listening" || heard.state === "later") return "";
  if (heard.state === "speaking") return heard.quote ? t("montage.roles.heardSpeech", { quote: heard.quote }) : t("montage.roles.heardSpeechPlain");
  return t("montage.roles.heardNone");
}

/**
 * Owner 13.12: ONE plain toggle per clip — «Основное · речь» (filled) or «Подсъём» (outline); a tap turns it over, and that is what the
 * build uses. The last «Основное» cannot be turned off (one clip always gives the speech).
 */
export function ClipToggle({ name, role, onlyMain, disabled, onTap, testId, silent = false }: {
  name: string; role: ClipRole; onlyMain?: boolean; disabled?: boolean; onTap: () => void; testId?: string;
  /** Listening heard no speech in this clip: an «Основное» clip says «без речи», never «речь» (round 2). */
  silent?: boolean;
}) {
  const main = role === "speaking";
  const text = main ? (silent ? t("montage.roles.mainSilent") : t("montage.roles.main")) : t("montage.roles.broll");
  return (
    <button type="button" disabled={disabled || (main && onlyMain)} onClick={onTap} aria-pressed={main} aria-label={t("montage.roles.tapAria", { name, what: text })}
      data-testid={testId ?? "clip-role"} data-role={role}
      className={clsx("chip min-h-[36px] shrink-0 border px-2.5 text-xs font-semibold disabled:opacity-100",
        main ? "border-ink bg-ink text-white" : "border-line bg-white text-ink")}>
      {text}
    </button>
  );
}

/** The hint line under a clip's name; a clip left as «Подсъём» that clearly talks offers «сделать основным?» (never switched by itself). */
export function ClipHint({ heard, role, disabled, onMakeMain }: { heard?: ScreenHearing | null; role: ClipRole; disabled?: boolean; onMakeMain: () => void }) {
  const hint = hearingHint(heard);
  if (!hint) return null;
  return (
    <span className="block truncate text-xs text-muted" data-testid="clip-heard">
      {hint}
      {role === "broll" && heard?.state === "speaking" && (
        <> · <button type="button" className="underline" disabled={disabled} onClick={onMakeMain} data-testid="clip-make-main">{t("montage.roles.makeMain")}</button></>
      )}
    </span>
  );
}

/**
 * «Понял так: основа — IMG_2454; речь также из — IMG_2450, IMG_2446; картинка — IMG_2451; моменты: …» — the plain result of the text, the
 * toggles and listening. `base`: the clip the text named as the base (it leads); without one every «Основное» clip is the base. Pure.
 */
export function understoodText(clips: ReadonlyArray<{ name: string; role: ClipRole; base?: boolean }>, moments?: string | null): string {
  const strip = (n: string) => n.replace(/\.[^.]+$/u, "");
  const talk = clips.filter((c) => c.role === "speaking");
  const based = talk.filter((c) => c.base);
  const main = (based.length ? based : talk).map((c) => strip(c.name));
  const also = based.length ? talk.filter((c) => !c.base).map((c) => strip(c.name)) : [];
  const pic = clips.filter((c) => c.role !== "speaking").map((c) => strip(c.name));
  return t("montage.roles.understood", {
    main: main.join(", "),
    also: also.length ? t("montage.roles.understoodAlso", { names: also.join(", ") }) : "",
    broll: pic.length ? pic.join(", ") : t("montage.roles.understoodNone"),
    moments: moments?.trim() ? t("montage.roles.understoodMoments", { moments: moments.trim() }) : "",
  });
}
