/**
 * New word times from the browser's Whisper (as in Social Assist: whisper-webgpu, word timestamps on the device) for the text the project
 * already has (the server's corrected words, the owner's hand edits, masked swear words). The text stays, the times come from the new
 * recognition: SA's `alignScript` (lib/montage/align.ts). When the project has no words, its words are in another language than the one
 * recognised (translated captions), or the two do not plausibly describe the same speech, the fresh recognition is taken as it is. Pure.
 */
import { alignWords } from "@/lib/montage/align-words";
import type { Word } from "@/lib/montage/types";
import { detectLanguage } from "./caption-text";

export function retimeWords(heard: readonly Word[], current: readonly Word[], language: "lv" | "ru" | "en"): { words: Word[]; aligned: boolean } {
  if (!current.length || !heard.length) return { words: heard.map((w) => ({ ...w })), aligned: false };
  const lang = detectLanguage(current.map((w) => w.raw ?? w.text));
  if (lang && lang !== language) return { words: heard.map((w) => ({ ...w })), aligned: false };
  const n = current.length;
  if (n < heard.length * 0.4 || n > heard.length * 2.5 + 3) return { words: heard.map((w) => ({ ...w })), aligned: false };
  const { words: out, matched } = alignWords(heard, current.map((w) => w.text).join(" "));
  // fewer than a third of the words found in the sound: not the same speech (another language, another take) — the fresh recognition wins
  if (matched < 0.34) return { words: heard.map((w) => ({ ...w })), aligned: false };
  return { words: out.map((w, i) => ({ ...w, id: i })), aligned: true };
}
