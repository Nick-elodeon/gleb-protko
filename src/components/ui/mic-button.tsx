"use client";
/**
 * «Надиктовать»: one microphone for every text field of the panel (owner 16.12). Press to record, press again to stop; the timer runs,
 * then «Распознаю…» and the text goes to `onText` (the field puts it at the cursor / appends it; NEVER auto-sent). The audio goes to
 * POST /api/voice/transcribe. If speech recognition is not connected (or off for this business) the button is not drawn at all.
 * MediaRecorder: audio/webm where it can, audio/mp4 on iOS Safari.
 */
import { useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { Icon } from "@/components/ui";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api-client";
import { t } from "@/i18n";

export type VoiceBiz = "polar" | "homestory";
const status = new Map<string, Promise<boolean>>();
const NONE = "-";
/** One status request per business per page load; any failure = off (the button stays hidden, nothing breaks). */
export function voiceEnabled(business?: VoiceBiz): Promise<boolean> {
  const k = business ?? NONE;
  let p = status.get(k);
  if (!p) { p = api<{ enabled: boolean }>(`/api/voice/transcribe${business ? `?business=${business}` : ""}`).then((r) => !!r.enabled, () => false); status.set(k, p); }
  return p;
}
export function useVoiceEnabled(business?: VoiceBiz): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => { let live = true; void voiceEnabled(business).then((v) => { if (live) setOn(v); }); return () => { live = false; }; }, [business]);
  return on;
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

export function MicButton({ onText, business, className, disabled }: { onText: (text: string) => void; business?: VoiceBiz; className?: string; disabled?: boolean }) {
  const toast = useToast();
  const on = useVoiceEnabled(business);
  const [state, setState] = useState<"idle" | "rec" | "wait">("idle");
  const [sec, setSec] = useState(0);
  const rec = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => () => { if (timer.current) clearInterval(timer.current); rec.current?.stream.getTracks().forEach((x) => x.stop()); }, []);
  if (!on) return null;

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

  return (
    <button type="button" disabled={disabled || state === "wait"} data-mic={state} onClick={() => (state === "rec" ? stop() : void start())}
      aria-label={state === "rec" ? t("voice.mic.stop") : t("voice.mic.start")} title={state === "rec" ? t("voice.mic.stop") : t("voice.mic.start")}
      className={clsx("inline-flex min-h-[40px] min-w-[40px] shrink-0 items-center justify-center gap-1.5 rounded-xl border px-2 text-small disabled:opacity-60",
        state === "rec" ? "border-bad bg-bad text-white" : "border-line bg-white text-ink-2 hover:border-ink", className)}>
      <Icon name="mic" className={clsx("h-4 w-4", state === "rec" && "animate-pulse")} />
      {state === "rec" && <span className="tabular-nums" aria-live="polite">{t("voice.mic.recording", { time: clock(sec) })}</span>}
      {state === "wait" && <span aria-live="polite">{t("voice.mic.recognizing")}</span>}
    </button>
  );
}
