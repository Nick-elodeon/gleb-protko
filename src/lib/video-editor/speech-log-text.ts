/**
 * «Как распознавалась речь» (P2-10, 09.12): the editor showed the raw recognition journal in English («device VAD… guard dropped…
 * using server (whisper.cpp)») with engine names. A person sees 2–4 plain lines instead: how much speech there is, who recognised it,
 * how many words, what was not recognised and what failed on the way. Engine names and internal numbers never reach the screen.
 * Pure (reads only the journal lines written by lib/video-editor/speech-source.ts).
 */
import { t } from "@/i18n";

const SPAN = /(\d+(?:\.\d+)?)–(\d+(?:\.\d+)?)/gu;
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const spans = (text: string) => [...text.matchAll(SPAN)].map((m) => `${clock(Number(m[1]))}–${clock(Number(m[2]))}`).join(", ");

export function speechLogSummary(lines: readonly string[]): string[] {
  const out: string[] = [];
  const add = (s: string) => { if (!out.includes(s)) out.push(s); };
  for (const line of lines) {
    if (line === "no sound track") add(t("montage.editor.wp2.log.noSound"));
    else if (line.startsWith("VAD speech here:")) {
      const sec = Number(/\((\d+(?:\.\d+)?) s\)\s*$/u.exec(line)?.[1] ?? NaN);
      if (Number.isFinite(sec)) add(sec < 0.5 ? t("montage.editor.wp2.log.noSpeech") : t("montage.editor.wp2.log.speech", { sec: Math.round(sec) }));
    } else if (line.startsWith("using ")) {
      const via = /^using (stored|server|device)/u.exec(line)?.[1];
      const n = Number(/: (\d+) words/u.exec(line)?.[1] ?? 0);
      add(via === "device" ? t("montage.editor.wp2.log.byDevice", { n }) : via === "stored" ? t("montage.editor.wp2.log.byStored", { n }) : t("montage.editor.wp2.log.byServer", { n }));
      const holes = line.split("not recognised ")[1];
      if (holes) add(t("montage.editor.wp2.log.holes", { spans: spans(holes) }));
    } else if (line === "stored: silent" || line === "device: no words") add(t("montage.editor.wp2.log.noWords"));
    else if (line.startsWith("result: ")) add(t("montage.editor.wp2.log.byServer", { n: Number(/^result: (\d+)/u.exec(line)?.[1] ?? 0) }));
    else if (/^translated \d+ cards \w+ → (lv|ru|en)/u.test(line)) add(t("montage.editor.wp2.log.translated", { lang: (/→ (lv|ru|en)/u.exec(line)?.[1] ?? "").toUpperCase() }));
    else if (line.startsWith("translate: failed")) add(t("montage.editor.wp2.log.translateFailed"));
    else if (line.startsWith("server: still running")) add(t("montage.editor.wp2.log.stillRunning"));
    else if (line.startsWith("server: unavailable") || line.startsWith("error: ")) add(t("montage.editor.wp2.log.serverDown"));
    else if (line.startsWith("device: failed")) add(t("montage.editor.wp2.log.deviceFailed"));
  }
  return out;
}
