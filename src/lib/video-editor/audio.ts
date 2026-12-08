/** Pure audio helpers of the editor: loudness windows, speech spans, WAV for transcription, music mix with ducking. */
import type { QuietWindow } from "@/lib/montage/quiet-window-detector";
import type { KeptSegment } from "@/lib/montage/time-map";
import type { MusicSettings } from "./doc";

export const ANALYSIS_RATE = 16_000;

/** 20 ms RMS windows over mono samples (numbers only: the samples themselves are not kept). */
export function rmsWindows(samples: Float32Array, sampleRate: number, windowSec = 0.02): QuietWindow[] {
  const size = Math.max(1, Math.round(sampleRate * windowSec));
  const out: QuietWindow[] = [];
  for (let at = 0; at < samples.length; at += size) {
    const end = Math.min(samples.length, at + size);
    let sum = 0;
    for (let i = at; i < end; i++) sum += samples[i] * samples[i];
    out.push({ start: at / sampleRate, end: end / sampleRate, rms: Math.sqrt(sum / (end - at)) });
  }
  return out;
}

export type Span = { start: number; end: number };

/**
 * Voiced intervals from RMS windows: above `max(floor × 3, 0.008)` where floor is the clip's own 10th percentile.
 * Short gaps are bridged, short blips dropped. Used to place a pasted/Gemini text on the timeline.
 */
export function speechSpans(windows: readonly QuietWindow[], opts: { bridge?: number; minSpan?: number } = {}): Span[] {
  const bridge = opts.bridge ?? 0.25, minSpan = opts.minSpan ?? 0.12;
  if (windows.length < 5) return [];
  const sorted = windows.map((w) => w.rms).sort((a, b) => a - b);
  const floor = sorted[Math.floor(sorted.length * 0.1)];
  const gate = Math.max(floor * 3, 0.008);
  const raw: Span[] = [];
  for (const w of windows) {
    if (w.rms < gate) continue;
    const last = raw.at(-1);
    if (last && w.start - last.end < 1e-3) last.end = w.end;
    else raw.push({ start: w.start, end: w.end });
  }
  const merged: Span[] = [];
  for (const s of raw) {
    const last = merged.at(-1);
    if (last && s.start - last.end <= bridge) last.end = s.end;
    else merged.push({ ...s });
  }
  return merged.filter((s) => s.end - s.start >= minSpan);
}

/**
 * The sound on the VIDEO's timeline (08.12, measured): a browser's decodeAudioData and a plain `ffmpeg -vn … -f wav` both start the
 * samples at the audio track's first sample and drop where that sample sits in the container. An MP4 whose audio starts at 0.478 s
 * (CapCut / Instagram re-exports, `-itsoffset`) decoded with the speech 0.478 s EARLY — every caption, cut and duck with it.
 * `audioStart` = the audio track's first timestamp (mediabunny); a negative one is the AAC priming the decoders already trim. Pure.
 */
export function onVideoTimeline(samples: Float32Array, rate: number, audioStart: number): Float32Array {
  const pad = Math.round(Math.min(10, Math.max(0, audioStart)) * rate);
  if (pad < Math.round(0.005 * rate)) return samples;
  const out = new Float32Array(samples.length + pad);
  out.set(samples, pad);
  return out;
}

/** ffmpeg: keep the container's t = 0 in the extracted sound (a late-starting audio track is padded with silence, not pulled to 0). */
export const FFMPEG_KEEP_AUDIO_START = ["-af", "aresample=async=1:first_pts=0"] as const;

/** 16-bit PCM mono WAV. */
export function encodeWav(samples: Float32Array, sampleRate: number): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const v = new DataView(bytes.buffer);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); str(8, "WAVE"); str(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, "data"); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return bytes;
}

/** Linear-interpolation resample of one channel (analysis quality only; the export keeps the source rate). */
export function resampleLinear(input: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return input;
  const n = Math.max(1, Math.round((input.length * to) / from));
  const out = new Float32Array(n);
  const k = from / to;
  for (let i = 0; i < n; i++) {
    const p = i * k, a = Math.floor(p), b = Math.min(input.length - 1, a + 1), f = p - a;
    out[i] = input[Math.min(input.length - 1, a)] * (1 - f) + input[b] * f;
  }
  return out;
}

export function mixToMono(channels: Float32Array[]): Float32Array {
  if (channels.length === 1) return channels[0];
  const out = new Float32Array(channels[0].length);
  for (const c of channels) for (let i = 0; i < out.length; i++) out[i] += c[i] / channels.length;
  return out;
}

export type MixInput = {
  /** Source voice channels at `rate`. */
  voice: Float32Array[];
  rate: number;
  kept: readonly KeptSegment[];
  outputDuration: number;
  /** Music channels already at `rate` (one or two); looped to the output length. */
  music?: Float32Array[];
  settings?: Pick<MusicSettings, "volume" | "fadeIn" | "fadeOut" | "duck" | "duckLevel">;
  /** Speech intervals in OUTPUT time (for ducking). */
  speech?: readonly Span[];
  /** OUTPUT spans where the source sound is off (own material put in «в разрез»): only the music plays there, not ducked. */
  mute?: readonly Span[];
  /** OUTPUT spans where the music is lowered by hand: the music gain there is multiplied by `level` (40 ms ramps). */
  dips?: readonly (Span & { level: number })[];
};

/** Smooth 0..1 "speech present" envelope: fast attack (80 ms), slow release (350 ms). */
export function duckEnvelope(speech: readonly Span[], length: number, rate: number): Float32Array {
  const env = new Float32Array(length);
  const attack = 1 - Math.exp(-1 / (0.08 * rate)), release = 1 - Math.exp(-1 / (0.35 * rate));
  let si = 0, level = 0;
  for (let i = 0; i < length; i++) {
    const t = i / rate;
    while (si < speech.length && speech[si].end <= t) si++;
    const on = si < speech.length && t >= speech[si].start ? 1 : 0;
    level += (on - level) * (on > level ? attack : release);
    env[i] = level;
  }
  return env;
}

/** Final audio of the export: kept parts of the voice, plus music with fades and ducking. Never clips (hard limit at ±1). */
export function mixAudio(m: MixInput): Float32Array[] {
  const length = Math.max(1, Math.round(m.outputDuration * m.rate));
  const channels = Math.max(1, Math.min(2, m.voice.length));
  const out = Array.from({ length: channels }, () => new Float32Array(length));
  for (const seg of m.kept) {
    const from = Math.round(seg.sourceStart * m.rate), to = Math.round(seg.sourceEnd * m.rate), at = Math.round(seg.outputStart * m.rate);
    for (let c = 0; c < channels; c++) {
      const src = m.voice[Math.min(c, m.voice.length - 1)];
      // 6 ms fade in/out at each cut: no click where two pieces meet
      const n = Math.min(to - from, length - at, src.length - from), edge = Math.min(Math.round(0.006 * m.rate), Math.floor(n / 2));
      for (let i = 0; i < n; i++) {
        const g = edge > 0 ? Math.min(1, i / edge, (n - 1 - i) / edge) : 1;
        out[c][at + i] = src[from + i] * g;
      }
    }
  }
  // muted spans: the source sound fades out over 30 ms and back in after
  for (const sp of m.mute ?? []) {
    const a = Math.max(0, Math.round(sp.start * m.rate)), b = Math.min(length, Math.round(sp.end * m.rate)), f = Math.round(0.03 * m.rate);
    for (const ch of out) for (let i = Math.max(0, a - f); i < Math.min(length, b + f); i++) {
      const g = i < a ? (a - i) / f : i >= b ? (i - b) / f : 0;
      ch[i] *= Math.min(1, g);
    }
  }
  if (m.music?.length && m.music[0].length && m.settings && m.settings.volume > 0) {
    const s = m.settings;
    // no speech spans found but ducking is on: find speech in the voice itself (loudness per 50 ms), so music never covers the voice
    const all = m.speech?.length ? m.speech : (s.duck ? voiceSpans(out[0], m.rate) : []);
    const spans = m.mute?.length ? withoutSpans(all, m.mute) : all;
    const duck = s.duck && spans.length ? duckEnvelope(spans, length, m.rate) : null;
    const dipGain = m.dips?.length ? dipEnvelope(m.dips, length, m.rate) : null;
    const fadeIn = Math.max(0, s.fadeIn) * m.rate, fadeOut = Math.max(0, s.fadeOut) * m.rate;
    for (let c = 0; c < channels; c++) {
      const mus = m.music[Math.min(c, m.music.length - 1)];
      for (let i = 0; i < length; i++) {
        let g = s.volume;
        if (fadeIn > 0 && i < fadeIn) g *= i / fadeIn;
        if (fadeOut > 0 && length - i < fadeOut) g *= (length - i) / fadeOut;
        if (duck) g *= 1 - duck[i] * (1 - s.duckLevel);
        if (dipGain) g *= dipGain[i];
        // loop with a 50 ms crossfade so the loop point does not click
        const L = mus.length, j = i % L, xf = Math.min(Math.round(0.05 * m.rate), Math.floor(L / 4));
        const v = i >= L && j < xf ? mus[j] * (j / xf) + mus[L - xf + j] * (1 - j / xf) : mus[j];
        out[c][i] += v * g;
      }
    }
  }
  // peak normalise to -1 dBFS instead of hard clipping (voice + music above full scale distorted)
  let peak = 0;
  for (const ch of out) for (let i = 0; i < ch.length; i++) { const a = Math.abs(ch[i]); if (a > peak) peak = a; }
  const limit = 0.891;
  if (peak > limit) { const k = limit / peak; for (const ch of out) for (let i = 0; i < ch.length; i++) ch[i] *= k; }
  return out;
}

/** Gain per sample for hand-lowered music stretches (1 outside, `level` inside, 40 ms linear ramps at the edges). */
export function dipEnvelope(dips: readonly (Span & { level: number })[], length: number, rate: number): Float32Array {
  const env = new Float32Array(length).fill(1);
  const ramp = Math.max(1, Math.round(0.04 * rate));
  for (const d of dips) {
    const a = Math.max(0, Math.round(d.start * rate)), b = Math.min(length, Math.round(d.end * rate));
    const lv = Math.max(0, Math.min(1, d.level));
    for (let i = Math.max(0, a - ramp); i < Math.min(length, b + ramp); i++) {
      const k = i < a ? (a - i) / ramp : i >= b ? (i - b + 1) / ramp : 0;
      env[i] = Math.min(env[i], lv + (1 - lv) * Math.min(1, k));
    }
  }
  return env;
}

/** Parts of `spans` outside `cut` (speech under a muted insert is not heard, so the music is not ducked there). */
export function withoutSpans(spans: readonly Span[], cut: readonly Span[]): Span[] {
  const out: Span[] = [];
  for (const s of spans) {
    let parts: Span[] = [{ start: s.start, end: s.end }];
    for (const c of cut) parts = parts.flatMap((p) => (c.end <= p.start || c.start >= p.end ? [p] : [...(c.start > p.start ? [{ start: p.start, end: c.start }] : []), ...(c.end < p.end ? [{ start: c.end, end: p.end }] : [])]));
    out.push(...parts);
  }
  return out;
}

/** Rough speech spans from the voice track: 50 ms windows louder than a third of the median non-silent level. */
export function voiceSpans(voice: Float32Array, rate: number): Span[] {
  const win = Math.max(1, Math.round(0.05 * rate)), rms: number[] = [];
  for (let i = 0; i < voice.length; i += win) {
    let e = 0; const end = Math.min(voice.length, i + win);
    for (let k = i; k < end; k++) e += voice[k] * voice[k];
    rms.push(Math.sqrt(e / Math.max(1, end - i)));
  }
  const loud = rms.filter((r) => r > 0.005).sort((a, b) => a - b);
  if (!loud.length) return [];
  const th = Math.max(0.005, loud[Math.floor(loud.length / 2)] / 3), out: Span[] = [];
  for (let w = 0; w < rms.length; w++) if (rms[w] > th) {
    const start = (w * win) / rate, end = ((w + 1) * win) / rate, last = out.at(-1);
    if (last && start - last.end < 0.3) last.end = end; else out.push({ start, end });
  }
  return out;
}

/** Map source-time speech spans onto the output timeline (cuts removed). */
export function speechInOutput(spans: readonly Span[], kept: readonly KeptSegment[]): Span[] {
  const out: Span[] = [];
  for (const s of spans) for (const k of kept) {
    const a = Math.max(s.start, k.sourceStart), b = Math.min(s.end, k.sourceEnd);
    if (b > a) out.push({ start: k.outputStart + a - k.sourceStart, end: k.outputStart + b - k.sourceStart });
  }
  return out.sort((x, y) => x.start - y.start);
}
