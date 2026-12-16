"use client";
/**
 * «Надиктовать»: one microphone for every text field of the panel (owner 16.12). Press to record, press again to stop; the timer runs,
 * then «Распознаю…» and the text goes to `onText` (the field puts it at the cursor / appends it; NEVER auto-sent). The audio goes to
 * POST /api/voice/transcribe. If speech recognition is not connected (or off for this business) the button is not drawn at all.
 * MediaRecorder: audio/webm where it can, audio/mp4 on iOS Safari.
 */
import { useEffect, useRef, useState, type RefObject } from "react";
import clsx from "clsx";
import { Icon } from "@/components/ui";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api-client";
import { t } from "@/i18n";
import { useLocale } from "@/i18n/provider";

export type VoiceBiz = "polar" | "homestory";
/** `server`: upload mode is possible (STT connected + allowed); `browser`: the browser's own dictation may be used (its audio goes to the browser vendor's cloud, so Polar needs the same switch). */
export type VoiceStatus = { server: boolean; browser: boolean };
const status = new Map<string, Promise<VoiceStatus>>();
const NONE = "-";
const OFF: VoiceStatus = { server: false, browser: false };
/** One status request per business per page load; any failure = off (the button stays hidden, nothing breaks). */
export function voiceStatus(business?: VoiceBiz): Promise<VoiceStatus> {
  const k = business ?? NONE;
  let p = status.get(k);
  if (!p) { p = api<{ enabled: boolean; browser?: boolean }>(`/api/voice/transcribe${business ? `?business=${business}` : ""}`).then((r) => ({ server: !!r.enabled, browser: !!r.browser }), () => OFF); status.set(k, p); }
  return p;
}
export function voiceEnabled(business?: VoiceBiz): Promise<boolean> { return voiceStatus(business).then((v) => v.server); }
/** Test hook: forget cached status answers. */
export function resetVoiceStatus() { status.clear(); }
export function useVoiceEnabled(business?: VoiceBiz): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => { let live = true; void voiceEnabled(business).then((v) => { if (live) setOn(v); }); return () => { live = false; }; }, [business]);
  return on;
}

/* ---------- browser dictation (Web Speech API) ---------- */
type SRResult = { isFinal: boolean; 0: { transcript: string } };
type SREvent = { resultIndex: number; results: ArrayLike<SRResult> };
type SR = { lang: string; continuous: boolean; interimResults: boolean; onresult: ((e: SREvent) => void) | null; onerror: ((e: { error?: string }) => void) | null; onend: (() => void) | null; start: () => void; stop: () => void; abort: () => void };
type SRCtor = new () => SR;
export const speechCtor = (): SRCtor | null => {
  if (typeof window === "undefined") return null;
  const W = window as unknown as { SpeechRecognition?: SRCtor; webkitSpeechRecognition?: SRCtor };
  return W.SpeechRecognition ?? W.webkitSpeechRecognition ?? null;
};
const isIOS = () => typeof navigator !== "undefined" && (/iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && (navigator.maxTouchPoints ?? 0) > 1));
export type DictLang = "ru" | "lv";
const LANG_TAG: Record<DictLang, string> = { ru: "ru-RU", lv: "lv-LV" };
const LANG_KEY = "mic.lang";
const readLang = (fallback: DictLang): DictLang => { try { const v = localStorage.getItem(LANG_KEY); return v === "ru" || v === "lv" ? v : fallback; } catch { return fallback; } };
const SILENCE_MS = 60_000;

export type MicMode = "browser" | "server" | null;
/** Which way this mic works here: browser dictation when the browser has it (and it is allowed), else upload when STT is connected, else nothing. */
export function useMicMode(business?: VoiceBiz, wantBrowser = true): MicMode {
  const [st, setSt] = useState<VoiceStatus | null>(null);
  const [sup, setSup] = useState(false);
  useEffect(() => { let live = true; setSup(!!speechCtor()); void voiceStatus(business).then((v) => { if (live) setSt(v); }); return () => { live = false; }; }, [business]);
  if (!st) return null;
  if (wantBrowser && sup && st.browser) return "browser";
  return st.server ? "server" : null;
}

/** True once the status is known and there is no way to dictate here (speech recognition not connected / off): the screen says so instead of silently having no mic. */
export function useMicOff(business?: VoiceBiz, wantBrowser = true): boolean {
  const mode = useMicMode(business, wantBrowser);
  const [known, setKnown] = useState(false);
  useEffect(() => { let live = true; void voiceStatus(business).then(() => { if (live) setKnown(true); }); return () => { live = false; }; }, [business]);
  return known && !mode;
}

type Base = { value: string; start: number | null; end: number | null; applied: string };
/**
 * Live dictation into a controlled field: interim words are shown at the cursor as they come, the final text stays, the cursor moves after it.
 * `onInterim("")` clears an unfinished preview. If the person types meanwhile, the next words go to the new cursor. Never submits anything.
 */
export function useDictation(value: string, setValue: (v: string) => void, ref?: RefObject<HTMLTextAreaElement | HTMLInputElement | null>, max?: number) {
  const cur = useRef(value); cur.current = value;
  const base = useRef<Base | null>(null);
  const apply = (text: string, final: boolean) => {
    const a = ref?.current ?? null;
    let b = base.current;
    if (!b || cur.current !== b.applied) b = { value: cur.current, start: a?.selectionStart ?? null, end: a?.selectionEnd ?? null, applied: cur.current };
    if (!text.trim()) { if (cur.current !== b.value) { cur.current = b.value; setValue(b.value); } base.current = { ...b, applied: b.value }; return; }
    const r = insertAt(b.value, text, b.start, b.end);
    const v = max ? r.value.slice(0, max) : r.value;
    cur.current = v; setValue(v);
    base.current = final ? { value: v, start: r.caret, end: r.caret, applied: v } : { ...b, applied: v };
    if (a) requestAnimationFrame(() => { try { a.setSelectionRange(r.caret, r.caret); } catch { /* not focusable */ } });
  };
  return { onText: (said: string) => apply(said, true), onInterim: (said: string) => apply(said, false) };
}

export const pickMime = (): string => {
  const MR = typeof MediaRecorder !== "undefined" ? MediaRecorder : null;
  if (!MR?.isTypeSupported) return "";
  return ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((m) => MR.isTypeSupported(m)) ?? "";
};
const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/** Put dictated text into a field value at the cursor (or append when the field has no selection): returns the new value and caret. */
export function insertAt(value: string, text: string, start?: number | null, end?: number | null): { value: string; caret: number } {
  const add = text.trim();
  if (start == null || end == null) { const v = value && !/\s$/.test(value) ? `${value} ${add}` : `${value}${add}`; return { value: v, caret: v.length }; }
  const before = value.slice(0, start), after = value.slice(end);
  const lead = before && !/\s$/.test(before) ? " " : "", tail = after && !/^\s/.test(after) ? " " : "";
  const v = `${before}${lead}${add}${tail}${after}`;
  return { value: v, caret: (before + lead + add).length };
}

export function MicButton({ onText, onInterim, business, className, disabled, browser = false, corner = false, showOff = false }: {
  onText: (text: string) => void;
  /** Live preview of unfinished words (browser dictation); `""` clears it. Use with `useDictation`. */
  onInterim?: (text: string) => void;
  business?: VoiceBiz; className?: string; disabled?: boolean;
  /** Use the browser's own dictation when it exists (live words). Off = upload mode only, as before. */
  browser?: boolean;
  /** Sit inside the bottom-right corner of the `relative` parent (a text area). */
  corner?: boolean;
  /** Where dictation is not available draw a muted mic that says so when pressed (default: nothing is drawn). */
  showOff?: boolean;
}) {
  const toast = useToast();
  const mode = useMicMode(business, browser);
  const off = useMicOff(business, browser);
  const ui = useLocale();
  const [lang, setLangState] = useState<DictLang>(ui);
  useEffect(() => { setLangState(readLang(ui)); }, [ui]);
  const langRef = useRef<DictLang>(lang); langRef.current = lang;
  const [state, setState] = useState<"idle" | "rec" | "wait">("idle");
  const [sec, setSec] = useState(0);
  const rec = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  // browser dictation state
  const sr = useRef<SR | null>(null);
  const want = useRef(false);
  const lastHeard = useRef(0);
  const pending = useRef("");
  const cb = useRef({ onText, onInterim }); cb.current = { onText, onInterim };
  const restarts = useRef(0);
  useEffect(() => () => {
    if (timer.current) clearInterval(timer.current);
    rec.current?.stream.getTracks().forEach((x) => x.stop());
    want.current = false; try { sr.current?.abort(); } catch { /* already ended */ }
  }, []);
  if (!mode) {
    if (!showOff || !off) return null;
    return (
      <span className={clsx("inline-flex items-center", corner && "absolute bottom-2 right-2 z-10")} data-mic-wrap="">
        <button type="button" data-mic="off" aria-label={t("voice.mic.off")} title={t("voice.mic.off")} onClick={() => toast.show({ text: t("voice.mic.off"), tone: "neutral" })}
          className={clsx("inline-flex min-h-[40px] min-w-[40px] shrink-0 items-center justify-center rounded-xl border border-line bg-white px-2 text-muted opacity-60", className)}>
          <Icon name="mic" className="h-4 w-4" />
        </button>
      </span>
    );
  }

  const setLang = (l: DictLang) => {
    setLangState(l); langRef.current = l;
    try { localStorage.setItem(LANG_KEY, l); } catch { /* private mode */ }
    if (want.current && sr.current) try { sr.current.stop(); } catch { /* restarts from onend with the new language */ }
  };

  /* ---- browser dictation ---- */
  const finishBrowser = () => {
    want.current = false;
    if (timer.current) { clearInterval(timer.current); timer.current = null; }
    const rest = pending.current.trim(); pending.current = "";
    if (rest) cb.current.onText(rest); else cb.current.onInterim?.("");
    setState("idle");
  };
  const runBrowser = (isRestart: boolean) => {
    const Ctor = speechCtor();
    if (!Ctor) { toast.show({ text: t("voice.mic.unsupported"), tone: "bad" }); finishBrowser(); return; }
    const r = new Ctor();
    r.lang = LANG_TAG[langRef.current];
    r.interimResults = true;
    r.continuous = !isIOS(); // iOS Safari: one phrase per start, restarted from onend
    r.onresult = (e) => {
      lastHeard.current = Date.now(); restarts.current = 0;
      let fin = "", interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) { const x = e.results[i]; (x.isFinal ? (fin += x[0].transcript) : (interim += x[0].transcript)); }
      if (fin.trim()) { pending.current = ""; cb.current.onText(fin.trim()); }
      pending.current = interim;
      cb.current.onInterim?.(interim.trim() ? interim : "");
    };
    r.onerror = (e) => {
      const err = e.error ?? "";
      if (err === "no-speech" || err === "aborted") return; // onend restarts or ends
      if (err === "not-allowed" || err === "service-not-allowed") {
        toast.show({ text: isRestart && restarts.current > 0 ? t("voice.mic.paused") : t("voice.mic.denied"), tone: "bad", ms: 9000 });
      } else if (err === "audio-capture") toast.show({ text: t("voice.mic.noMic"), tone: "bad", ms: 9000 });
      else if (err === "network") toast.show({ text: t("voice.mic.network"), tone: "bad", ms: 9000 });
      want.current = false;
    };
    r.onend = () => {
      if (sr.current === r) sr.current = null;
      if (want.current && Date.now() - lastHeard.current < SILENCE_MS) {
        restarts.current += 1;
        setTimeout(() => {
          if (!want.current) return;
          try { runBrowser(true); } catch { toast.show({ text: t("voice.mic.paused"), tone: "neutral", ms: 6000 }); finishBrowser(); }
        }, 150);
        return;
      }
      finishBrowser();
    };
    sr.current = r;
    r.start();
  };
  const startBrowser = () => {
    want.current = true; lastHeard.current = Date.now(); pending.current = ""; restarts.current = 0;
    setSec(0); setState("rec");
    timer.current = setInterval(() => { if (Date.now() - lastHeard.current >= SILENCE_MS && want.current) { want.current = false; try { sr.current?.stop(); } catch { /* ended */ } } }, 1000);
    try { runBrowser(false); } catch { toast.show({ text: t("voice.mic.unsupported"), tone: "bad" }); finishBrowser(); }
  };
  const stopBrowser = () => { want.current = false; try { sr.current?.stop(); } catch { /* ended */ } if (!sr.current) finishBrowser(); };

  /* ---- upload mode ---- */
  const send = async (blob: Blob, mime: string) => {
    setState("wait");
    try {
      const fd = new FormData();
      if (business) fd.set("business", business);
      fd.set("file", blob, `voice.${mime.includes("mp4") ? "m4a" : "webm"}`);
      const r = await api<{ text: string }>("/api/voice/transcribe", { method: "POST", body: fd });
      if (r.text?.trim()) onText(r.text.trim());
    } catch (e) { toast.error(e); } finally { setState("idle"); }
  };

  const start = async () => {
    if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) { toast.show({ text: t("voice.mic.unsupported"), tone: "bad" }); return; }
    let stream: MediaStream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch (e) {
      const name = (e as { name?: string }).name;
      toast.show({ text: name === "NotFoundError" ? t("voice.mic.noMic") : t("voice.mic.denied"), tone: "bad", ms: 9000 });
      return;
    }
    const mime = pickMime();
    const r = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    chunks.current = [];
    r.ondataavailable = (ev) => { if (ev.data.size) chunks.current.push(ev.data); };
    r.onstop = () => {
      stream.getTracks().forEach((x) => x.stop());
      if (timer.current) { clearInterval(timer.current); timer.current = null; }
      const type = r.mimeType || mime || "audio/webm";
      void send(new Blob(chunks.current, { type }), type);
    };
    rec.current = r; setSec(0); setState("rec");
    timer.current = setInterval(() => setSec((x) => x + 1), 1000);
    r.start();
  };
  const stop = () => { if (rec.current?.state === "recording") rec.current.stop(); };

  const isBrowser = mode === "browser";
  const recording = state === "rec";
  const onClick = () => (isBrowser ? (recording ? stopBrowser() : startBrowser()) : recording ? stop() : void start());
  const label = recording ? t("voice.mic.stop") : t("voice.mic.start");

  return (
    <span className={clsx("inline-flex items-center gap-1.5", corner && "absolute bottom-2 right-2 z-10", corner && "max-w-[calc(100%-1rem)]")} data-mic-wrap="">
      {isBrowser && (
        <button type="button" data-mic-lang={lang} disabled={disabled} onClick={() => setLang(lang === "ru" ? "lv" : "ru")}
          aria-label={t("voice.mic.lang", { lang: lang.toUpperCase() })} title={t("voice.mic.lang", { lang: lang.toUpperCase() })}
          className="inline-flex min-h-[32px] min-w-[40px] items-center justify-center rounded-full border border-line bg-white px-2 text-small font-semibold text-ink-2 hover:border-ink">
          {lang.toUpperCase()}
        </button>
      )}
      <button type="button" disabled={disabled || state === "wait"} data-mic={state} data-mic-mode={mode} onClick={onClick}
        aria-label={label} aria-pressed={recording} title={label}
        className={clsx("inline-flex min-h-[40px] min-w-[40px] shrink-0 items-center justify-center gap-1.5 rounded-xl border px-2 text-small disabled:opacity-60",
          recording ? (isBrowser ? "border-bad bg-white text-ink" : "border-bad bg-bad text-white") : "border-line bg-white text-ink-2 hover:border-ink", className)}>
        {recording && isBrowser
          ? <span className="h-2.5 w-2.5 shrink-0 animate-pulse rounded-full bg-bad" aria-hidden />
          : <Icon name="mic" className={clsx("h-4 w-4", recording && "animate-pulse")} />}
        {recording && isBrowser && <span aria-live="polite">{t("voice.mic.listening")}</span>}
        {recording && !isBrowser && <span className="tabular-nums" aria-live="polite">{t("voice.mic.recording", { time: clock(sec) })}</span>}
        {state === "wait" && <span aria-live="polite">{t("voice.mic.recognizing")}</span>}
      </button>
    </span>
  );
}
