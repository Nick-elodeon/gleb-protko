"use client";
/**
 * Frame-accurate local export (WebCodecs through mediabunny, loaded only when «Экспорт» is pressed).
 * Frames are decoded, painted by the same `drawMontage` as the preview, cut by the same time map, re-encoded; the voice and the
 * music are mixed by `mixAudio` (cuts, fades, ducking). Faster than real time, does not depend on the tab being visible.
 */
import type { MontageProject } from "@/lib/montage/types";
import { buildTimeMap, sourceToOutput } from "@/lib/montage/time-map";
import { DEFAULT_FRAME, drawFootage, frameSize } from "@/lib/montage/frame";
import { drawMontage } from "@/lib/montage/compose";
import { footageZoom } from "@/lib/montage/zoom";
import { mixAudio, speechInOutput, type Span } from "../audio";
import type { DecodedAudio } from "./media";
import type { MontageInsert, MusicSettings } from "../doc";
import { insertAt } from "../timeline";
import { insertUrl } from "./inserts";
import { insertAlpha } from "../broll";
import { VIDEO_LIMITS } from "../limits";

export type ExportProgress = { progress: number; phase: "prepare" | "audio" | "video" | "finish"; etaSec?: number };
export type ExportResult = {
  blob: Blob; ms: number; width: number; height: number; expectedSeconds: number; videoCodec: string; audioCodec: string | null;
  /** frames where a plaque should be on screen but the animation layer did not come (after one retry) */
  missedOverlayFrames: number; overlayFrames: number;
};

export type ExportOptions = {
  voice: DecodedAudio | null;
  music?: { audio: DecodedAudio; settings: MusicSettings } | null;
  speech?: readonly Span[];
  onProgress: (p: ExportProgress) => void;
  signal?: AbortSignal;
  /** Claude montage: the animation layer at a source second (rendered in the sandbox), drawn on top like in the preview. */
  overlay?: (sourceSec: number) => Promise<ImageBitmap | null>;
  /** Own material over the montage: the picture at a source second (called with non-decreasing seconds). */
  inserts?: (sourceSec: number) => Promise<{ draw: (ctx: OffscreenCanvasRenderingContext2D, r: { dx: number; dy: number; dw: number; dh: number }) => void; w: number; h: number; alpha?: number } | null>;
  /** OUTPUT spans where the source sound is off (inserts «в разрез»). */
  mute?: readonly Span[];
  /** OUTPUT spans where the music is lowered by hand. */
  dips?: readonly (Span & { level: number })[];
};

const aborted = () => new DOMException("Aborted", "AbortError");

export async function exportMontageMp4(file: File, project: MontageProject, o: ExportOptions): Promise<ExportResult> {
  const began = performance.now();
  const mb = await import("mediabunny");
  if (o.signal?.aborted) throw aborted();
  const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error("NO_VIDEO_TRACK");
    const srcW = track.displayWidth, srcH = track.displayHeight;
    const frame = project.frame ?? DEFAULT_FRAME;
    const { w: width, h: height } = frameSize(frame.format, srcW, srcH);
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("CANVAS_UNAVAILABLE");
    const map = project.cuts?.length ? buildTimeMap(project.duration, project.cuts) : null;
    const expectedSeconds = map?.outputDuration ?? project.duration;

    const target = new mb.BufferTarget();
    const output = new mb.Output({ format: new mb.Mp4OutputFormat(), target });
    const vcodec = await mb.getFirstEncodableVideoCodec(output.format.getSupportedVideoCodecs(), { width, height });
    if (!vcodec) throw new Error("NO_VIDEO_ENCODER");
    // a long reel (owner 12.12: an edited 4:19 video, up to 10 min) stays under the library's upload limit: the bitrate is capped by the
    // length; a short one keeps the high quality as before
    const cap = exportBitrateCap(expectedSeconds);
    const vsource = new mb.CanvasSource(canvas, { codec: vcodec, bitrate: cap ?? mb.QUALITY_HIGH });
    output.addVideoTrack(vsource);

    let acodec: string | null = null;
    let asource: InstanceType<typeof mb.AudioBufferSource> | null = null;
    let mixed: Float32Array[] | null = null;
    let rate = 0;
    if (o.voice || o.music) {
      // music alone (a silent source) is still mixed in
      const voice = o.voice ?? { rate: o.music!.audio.rate, channels: [new Float32Array(0)], seconds: 0 };
      rate = voice.rate;
      const kept = map?.kept ?? [{ sourceStart: 0, sourceEnd: project.duration, outputStart: 0, outputEnd: project.duration }];
      let music: Float32Array[] | undefined;
      if (o.music) {
        // music at the voice rate: nearest-neighbour is fine for a bed under speech
        const m = o.music.audio;
        music = m.channels.map((ch) => {
          if (m.rate === rate) return ch;
          const n = Math.round((ch.length * rate) / m.rate), out = new Float32Array(n);
          for (let i = 0; i < n; i++) out[i] = ch[Math.min(ch.length - 1, Math.floor((i * m.rate) / rate))];
          return out;
        });
      }
      mixed = mixAudio({
        voice: voice.channels, rate, kept, outputDuration: expectedSeconds, music,
        settings: o.music?.settings, speech: o.music?.settings.duck ? speechInOutput(o.speech ?? [], kept) : undefined,
        mute: o.mute, dips: o.dips,
      });
      const found = await mb.getFirstEncodableAudioCodec(output.format.getSupportedAudioCodecs(), { numberOfChannels: mixed.length, sampleRate: rate });
      if (found) { acodec = found; asource = new mb.AudioBufferSource({ codec: found, bitrate: mb.QUALITY_HIGH }); output.addAudioTrack(asource); }
    }

    await output.start();
    if (o.signal?.aborted) { await output.cancel(); throw aborted(); }
    if (asource && mixed) {
      o.onProgress({ progress: 0, phase: "audio" });
      const buf = new AudioBuffer({ numberOfChannels: mixed.length, length: mixed[0].length, sampleRate: rate });
      mixed.forEach((ch, i) => buf.copyToChannel(ch as Float32Array<ArrayBuffer>, i));
      await asource.add(buf);
    }
    const sink = new mb.VideoSampleSink(track);
    const lastFrame = 1 / 30;
    let missed = 0, overlayFrames = 0;
    const startedVideo = performance.now();
    for await (const sample of sink.samples()) {
      if (o.signal?.aborted) { sample.close(); await output.cancel(); throw aborted(); }
      const t = sample.timestamp;
      const at = map ? sourceToOutput(map, t) : t;
      if (at === null) { sample.close(); continue; }
      const seg = map?.kept.find((s) => t >= s.sourceStart && t < s.sourceEnd);
      const visible = seg ? Math.min(sample.duration || lastFrame, seg.sourceEnd - t) : sample.duration || lastFrame;
      if (visible > 0) {
        ctx.clearRect(0, 0, width, height);
        const own = o.inserts ? await o.inserts(t) : null;
        const alpha = own?.alpha ?? 1;
        // the same cross-fade as the preview: the footage under a fading b-roll
        if (!own || alpha < 1) { const z = footageZoom(t, project.zooms, srcW, srcH); drawFootage(ctx, (r) => sample.draw(ctx, r.dx, r.dy, r.dw, r.dh), srcW, srcH, width, height, frame, z.zoom, z.focus); }
        if (own) { ctx.globalAlpha = alpha; drawFootage(ctx, (r) => own.draw(ctx, r), own.w, own.h, width, height, { ...frame, fit: "cover", pan: 0.5 }, 1); ctx.globalAlpha = 1; }
        drawMontage(ctx, width, height, t, project);
        if (o.overlay && project.anims?.some((a) => t >= a.start && t < a.end)) {
          overlayFrames++;
          // the layer is drawn in the sandbox: one slow answer is asked again before the frame goes without its plaque
          const bmp = (await o.overlay(t)) ?? (await o.overlay(t));
          if (bmp) { ctx.drawImage(bmp, 0, 0, width, height); bmp.close(); } else missed++;
        }
        await vsource.add(at, visible);
        const done = Math.min(0.99, at / expectedSeconds), spent = (performance.now() - startedVideo) / 1000;
        o.onProgress({ progress: done, phase: "video", etaSec: done > 0.03 ? Math.round((spent / done) * (1 - done)) : undefined });
      }
      sample.close();
    }
    o.onProgress({ progress: 0.99, phase: "finish" });
    await output.finalize();
    const buffer = target.buffer;
    if (!buffer) throw new Error("EXPORT_EMPTY");
    return { blob: new Blob([buffer], { type: "video/mp4" }), ms: performance.now() - began, width, height, expectedSeconds, videoCodec: vcodec, audioCodec: acodec, missedOverlayFrames: missed, overlayFrames };
  } finally {
    input.dispose?.();
  }
}

/**
 * The video bitrate of the export so the file stays under `maxExportBytes` (10 % spare, the sound's 192 kbit/s out): null = no cap
 * needed (≤ ~3 min keep mediabunny's QUALITY_HIGH, ≈ 6 Mbit/s for 1080×1920). Pure.
 */
export function exportBitrateCap(seconds: number, maxBytes = VIDEO_LIMITS.maxExportBytes): number | null {
  if (!(seconds > 0)) return null;
  const bps = Math.floor((maxBytes * 0.9 * 8) / seconds) - 192_000;
  return bps >= 6_000_000 ? null : Math.max(1_200_000, bps);
}

/** Export error → text for the person. */
export function exportErrorText(e: unknown): string {
  if (e instanceof DOMException && e.name === "AbortError") return "Экспорт отменён. Проект не изменился.";
  const m = e instanceof Error ? e.message : String(e);
  if (m === "NO_VIDEO_ENCODER") return "Этот браузер не умеет кодировать видео. Откройте редактор в актуальном Chrome или Edge.";
  if (m === "NO_VIDEO_TRACK") return "В файле нет видеодорожки.";
  if (m === "CANVAS_UNAVAILABLE") return "Браузер не дал создать холст для экспорта.";
  if (m === "INSERT_LOAD") return `Не удалось загрузить свой материал «${(e as { material?: string }).material ?? ""}» из материалов. Проверьте связь и нажмите «Собрать заново».`;
  if (/fetch|network/i.test(m)) return "Пропала связь при сборке. Нажмите «Собрать заново» — проект не изменился.";
  if (/memory|alloc/i.test(m)) return "Не хватило памяти для экспорта. Закройте лишние вкладки или сократите ролик.";
  return "Экспорт не удался. Попробуйте ещё раз или откройте редактор в Chrome/Edge.";
}

// ------------------------------------------------------------------ own material (inserts) for the export

type InsertSource = { draw: (ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D, r: { dx: number; dy: number; dw: number; dh: number }) => void; w: number; h: number; alpha: number };

/**
 * Frames of the inserts for the MP4 export. `at(t)` must be called with non-decreasing source seconds (the export goes forward).
 * Throws INSERT_LOAD when a file of the materials cannot be read (the person sees which one).
 */
export async function exportInserts(inserts: readonly MontageInsert[] | undefined, signal?: AbortSignal) {
  const list = inserts ?? [];
  const mb = list.some((x) => x.kind === "video") ? await import("mediabunny") : null;
  const photos = new Map<string, ImageBitmap>();
  type Vid = { it: AsyncGenerator<import("mediabunny").VideoSample, void, unknown>; cur: import("mediabunny").VideoSample | null; next: import("mediabunny").VideoSample | null; done: boolean; w: number; h: number; dispose: () => void };
  const vids = new Map<string, Vid>();
  for (const x of list) {
    const key = x.id;
    const r = await fetch(insertUrl(x, true), { signal });
    if (!r.ok) throw Object.assign(new Error("INSERT_LOAD"), { material: x.name });
    const blob = await r.blob();
    if (x.kind === "photo") { photos.set(key, await createImageBitmap(blob)); continue; }
    const input = new mb!.Input({ source: new mb!.BlobSource(blob), formats: mb!.ALL_FORMATS });
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw Object.assign(new Error("INSERT_LOAD"), { material: x.name });
    const sink = new mb!.VideoSampleSink(track);
    const from = x.from ?? 0;
    vids.set(key, { it: sink.samples(from, from + (x.end - x.start) + 0.5), cur: null, next: null, done: false, w: track.displayWidth, h: track.displayHeight, dispose: () => input.dispose?.() });
  }
  const at = async (t: number): Promise<InsertSource | null> => {
    const x = insertAt(list, t);
    if (!x) return null;
    const p = photos.get(x.id);
    const alpha = insertAlpha(x, t);
    if (p) return { w: p.width, h: p.height, alpha, draw: (ctx, r) => ctx.drawImage(p, r.dx, r.dy, r.dw, r.dh) };
    const v = vids.get(x.id);
    if (!v) return null;
    const want = (x.from ?? 0) + (t - x.start);
    // move forward until the next sample starts after `want`
    for (;;) {
      if (!v.next && !v.done) { const n = await v.it.next(); if (n.done) v.done = true; else v.next = n.value; }
      if (v.next && v.next.timestamp <= want + 1e-3) { v.cur?.close(); v.cur = v.next; v.next = null; continue; }
      break;
    }
    const s = v.cur ?? v.next;
    if (!s) return null;
    return { w: v.w, h: v.h, alpha, draw: (ctx, r) => s.draw(ctx as never, r.dx, r.dy, r.dw, r.dh) };
  };
  const done = () => {
    for (const b of photos.values()) b.close();
    for (const v of vids.values()) { v.cur?.close(); v.next?.close(); void v.it.return?.(undefined); v.dispose(); }
  };
  return { at, done, count: list.length };
}
