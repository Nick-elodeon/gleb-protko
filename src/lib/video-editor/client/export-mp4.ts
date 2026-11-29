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
import { zoomScale } from "@/lib/montage/zoom";
import { mixAudio, speechInOutput, type Span } from "../audio";
import type { DecodedAudio } from "./media";
import type { MusicSettings } from "../doc";

export type ExportProgress = { progress: number; phase: "audio" | "video" | "finish" };
export type ExportResult = { blob: Blob; ms: number; width: number; height: number; expectedSeconds: number; videoCodec: string; audioCodec: string | null };

export type ExportOptions = {
  voice: DecodedAudio | null;
  music?: { audio: DecodedAudio; settings: MusicSettings } | null;
  speech?: readonly Span[];
  onProgress: (p: ExportProgress) => void;
  signal?: AbortSignal;
  /** Claude montage: the animation layer at a source second (rendered in the sandbox), drawn on top like in the preview. */
  overlay?: (sourceSec: number) => Promise<ImageBitmap | null>;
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
    const vsource = new mb.CanvasSource(canvas, { codec: vcodec, bitrate: mb.QUALITY_HIGH });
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
    for await (const sample of sink.samples()) {
      if (o.signal?.aborted) { sample.close(); await output.cancel(); throw aborted(); }
      const t = sample.timestamp;
      const at = map ? sourceToOutput(map, t) : t;
      if (at === null) { sample.close(); continue; }
      const seg = map?.kept.find((s) => t >= s.sourceStart && t < s.sourceEnd);
      const visible = seg ? Math.min(sample.duration || lastFrame, seg.sourceEnd - t) : sample.duration || lastFrame;
      if (visible > 0) {
        ctx.clearRect(0, 0, width, height);
        drawFootage(ctx, (r) => sample.draw(ctx, r.dx, r.dy, r.dw, r.dh), srcW, srcH, width, height, frame, zoomScale(t, project.zooms));
        drawMontage(ctx, width, height, t, project);
        if (o.overlay && project.anims?.some((a) => t >= a.start && t < a.end)) {
          const bmp = await o.overlay(t);
          if (bmp) { ctx.drawImage(bmp, 0, 0, width, height); bmp.close(); }
        }
        await vsource.add(at, visible);
        o.onProgress({ progress: Math.min(0.99, at / expectedSeconds), phase: "video" });
      }
      sample.close();
    }
    o.onProgress({ progress: 0.99, phase: "finish" });
    await output.finalize();
    const buffer = target.buffer;
    if (!buffer) throw new Error("EXPORT_EMPTY");
    return { blob: new Blob([buffer], { type: "video/mp4" }), ms: performance.now() - began, width, height, expectedSeconds, videoCodec: vcodec, audioCodec: acodec };
  } finally {
    input.dispose?.();
  }
}

/** Export error → text for the person. */
export function exportErrorText(e: unknown): string {
  if (e instanceof DOMException && e.name === "AbortError") return "Экспорт отменён. Проект не изменился.";
  const m = e instanceof Error ? e.message : String(e);
  if (m === "NO_VIDEO_ENCODER") return "Этот браузер не умеет кодировать видео. Откройте редактор в актуальном Chrome или Edge.";
  if (m === "NO_VIDEO_TRACK") return "В файле нет видеодорожки.";
  if (m === "CANVAS_UNAVAILABLE") return "Браузер не дал создать холст для экспорта.";
  if (/memory|alloc/i.test(m)) return "Не хватило памяти для экспорта. Закройте лишние вкладки или сократите ролик.";
  return "Экспорт не удался. Попробуйте ещё раз или откройте редактор в Chrome/Edge.";
}
