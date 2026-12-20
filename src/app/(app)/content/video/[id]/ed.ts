import type { MontageDoc } from "@/lib/video-editor/doc";
import type { MontageProject } from "@/lib/montage/types";
import type { TimeMap } from "@/lib/montage/time-map";
import type { AudioAnalysis, DecodedAudio } from "@/lib/video-editor/client/media";
import type { EditorProps } from "./editor-types";
import type { CapLangCode, LangPair } from "@/lib/video-editor/caption-langs";

/** What the editor shell gives to its panels. */
export type Ed = {
  project: EditorProps["project"];
  projectId: string;
  proj: MontageDoc;
  mp: MontageProject;
  setProj: (fn: (p: MontageDoc) => MontageDoc) => void;
  replaceDoc: (d: MontageDoc) => void;
  undo: () => void; redo: () => void; canUndo: boolean; canRedo: boolean;
  /** Current source time, seconds. */
  t: number;
  seekSource: (s: number) => void;
  seekOutput: (o: number) => void;
  playRange: (from: number, to: number) => void;
  canWrite: boolean;
  ai: EditorProps["ai"];
  brand: EditorProps["brand"];
  brandStyle: EditorProps["brandStyle"];
  /** server URL of the source video (null when the project has none): the brand card shows the style on its first second */
  sourceUrl?: string | null;
  file: File | null;
  /** the whole server copy is still downloading (owner 12.12: the player streams it meanwhile): its line, «Загружаю видео с сервера · 45 %» */
  sourceLoading: string;
  /** the whole file once it is here — waits for the background download of the server copy; null = there is none (or it stopped) */
  needFile: (signal?: AbortSignal) => Promise<File | null>;
  audio: DecodedAudio | null;
  analysis: AudioAnalysis | null;
  audioState: "idle" | "working" | "none";
  /** speech recognition in the browser (Whisper): state and start */
  asr: { busy: boolean; progress: { phase: "download" | "decode" | "model-load" | "transcribe"; progress: number } | null; error: string; step?: "stored" | "device" | "server"; since?: number; speech?: CapLangCode; captions?: CapLangCode; phase?: "align" | "fix" | "translate"; source?: boolean };
  recognise: (lang: "lv" | "ru" | "en") => Promise<boolean>;
  /** «Сделать титры» in one click: the words come (stored on the server → this browser → our server) and become the brand captions */
  makeCaptions: () => void;
  /** «Язык видео» / «Язык титров» next to «Сделать титры» (remembered per business); the next press runs with this pair */
  langPair: LangPair;
  setLangPair: (p: LangPair) => void;
  /** the captions were recognised, their translation failed («Перевести ещё раз» repeats only the translation) */
  translateError: { to: CapLangCode; message: string } | null;
  retryTranslate: () => void;
  /** «Только титры» / «Сделать титры»: where the last run ended ("" = not asked) */
  capOnly: "" | "gate" | "running" | "done" | "silent" | "failed";
  /** «Подробности распознавания»: what each engine heard, the guard and the coverage (08.12) */
  speechLog: string[];
  /** the server build saved the project without words: «no_speech» (no voice found) or «failed» (voice, nothing recognised) */
  buildSpeech?: "ok" | "no_speech" | "failed";
  /** speech stretches no engine recognised («не распознано 0:03–0:14») */
  speechHoles: Array<{ start: number; end: number }>;
  music: DecodedAudio | null;
  setMusic: (m: DecodedAudio | null) => void;
  /** A library track is being fetched / could not be fetched (text for the person). */
  musicLoading: boolean;
  musicError: string;
  say: (text: string, tone?: "ok" | "bad" | "info") => void;
  save: (opts?: { note?: string; source?: string; aiRunId?: string; doc?: MontageDoc }) => Promise<number | null>;
  savedVersion: number;
  dirty: boolean;
  saving: boolean;
  outDur: number;
  map: TimeMap | null;
  /** Claude montage on: the export draws its animation layer frame by frame (from the sandbox). */
  /** The plaque of the Claude montage picked on the preview or in the list (its name), or null. */
  selAnim: string | null;
  setSelAnim: (name: string | null) => void;
  /** Where the preview shows plaques (the Claude layer is on): hand edits of fonts and positions make sense. */
  plaquesShown: boolean;
  /** The caption band as fractions of the frame height; a dragged plaque never enters it. */
  captionBand: { y0: number; y1: number } | null;
  /** SA MG0/MG5: the export of an auto-montage is reported to the server (numbers only) */
  reportExport?: (info: { exportSec: number; outputSec: number; cuts: number; animations: number; zooms: number; captionCards: number }) => void;
  /** a montage / captions run is changing the document now (or is about to): the automatic render waits for its version */
  holdExport?: boolean;
  /** the plaque layer of the Claude montage can draw frames (false while it loads): the automatic render waits for it */
  layerReady?: boolean;
  claudeLayer?: () => Promise<{ frame: (sourceSec: number) => Promise<ImageBitmap | null>; done: () => void } | null>;
};
