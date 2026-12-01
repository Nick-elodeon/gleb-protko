/**
 * What the remix renderer is allowed to do to a video, and the guard that proves it (порт Social Assist render-plan.ts).
 *
 * A remix is a real edit: other cut, other length, other order, other hook. It never uses anything meant to fool duplicate
 * detection: no noise or grain, no micro speed / crop / frame-rate changes, no mirroring, no rotation, no colour shifts,
 * no pitch shifts, no metadata spoofing. Metadata is only REMOVED (GPS, device, creation time).
 * There is no end card and no logo at the end: a variant ends on the last kept phrase of the video.
 *
 * Captions and the hook are NOT burned in here: the variant lands as a project of the GP video editor (words, caption cards,
 * hook plaque), and the editor's export draws them, exactly like «Ролик из материалов».
 *
 * The renderer is a closed list: every ffmpeg filter and every output option has to be on the lists below, and
 * assertAllowedRenderArgs() throws on anything else.
 */

export const RENDER_FRAME = { w: 1080, h: 1920 } as const;
export const TARGET_LUFS = -14;

/** Editing operations a variant may consist of. */
export const ALLOWED_RENDER_OPS = ['cut', 'reorder', 'concat', 'reframe-to-9x16', 'loudness-normalise', 'audio-seam-fade', 'strip-private-metadata', 'encode-h264-aac'] as const;
export type RenderOp = (typeof ALLOWED_RENDER_OPS)[number];

/** Techniques that exist only to dodge fingerprinting, plus the end card the owner never wants. */
export const FORBIDDEN_TECHNIQUES = ['noise', 'speed-change', 'micro-crop', 'fps-change', 'mirror', 'rotate', 'colour-shift', 'pitch-shift', 'metadata-spoof', 'sharpen-blur-jitter', 'end-card'] as const;

/** ffmpeg filters the renderer may use. `crop` / `scale` are further restricted to the exact output size (reframe), see below. */
export const ALLOWED_FILTERS = new Set(['scale', 'crop', 'setsar', 'split', 'boxblur', 'overlay', 'concat', 'aresample', 'aformat', 'afade', 'loudnorm', 'apad', 'atrim', 'format']);

/** Filters (and options) that implement a forbidden technique; used by the tests as an independent second check. */
export const FORBIDDEN_FILTERS = new Set([
  'noise', 'hflip', 'vflip', 'transpose', 'rotate', 'setpts', 'asetpts', 'atempo', 'fps', 'framerate', 'minterpolate', 'tblend', 'tmix', 'eq', 'hue', 'colorbalance', 'colorchannelmixer', 'curves',
  'lut', 'lutrgb', 'lutyuv', 'vignette', 'unsharp', 'gblur', 'deband', 'lenscorrection', 'perspective', 'rubberband', 'asetrate', 'aresample_rate', 'chorus', 'aecho', 'volume', 'pad', 'zoompan', 'shear',
  // an end card / logo is a looped still or a drawn text after the video: never
  'loop', 'drawtext', 'movie', 'color',
]);

export type RenderSegment = { start: number; end: number };
export type RenderPlan = {
  segments: RenderSegment[];
  fit: 'cover' | 'blur';
  /** The audio is rendered by a separate audio-only pass (cut, join, safe loudnorm) and muxed here. */
  audioFile?: string;
  /** Loop variant: 30/50 ms audio fades so the replay seam does not click. */
  loopSeam: boolean;
  /** The source has an audio track (otherwise the audio pass writes silence, so the editor always gets a sound track). */
  hasAudio: boolean;
};

export const segmentsDuration = (segments: RenderSegment[]) => segments.reduce((sum, segment) => sum + (segment.end - segment.start), 0);

const t3 = (value: number) => Math.max(0, value).toFixed(3);

/** Video chain for one input segment: cover-crop to 9:16, or the whole picture over its own blurred copy. */
function reframe(index: number, fit: 'cover' | 'blur') {
  const { w, h } = RENDER_FRAME;
  const fill = `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h}`;
  if (fit === 'cover') return `[${index}:v]${fill},setsar=1[v${index}]`;
  return `[${index}:v]split=2[bg${index}][fg${index}];[bg${index}]${fill},boxblur=24:2[b${index}];[fg${index}]scale=${w}:${h}:force_original_aspect_ratio=decrease[f${index}];[b${index}][f${index}]overlay=(W-w)/2:(H-h)/2,setsar=1[v${index}]`;
}

/** A source wider than 4:5 keeps its whole picture over a blurred copy; a vertical one is cover-cropped (as the editor does). */
export const fitFor = (width: number, height: number): 'cover' | 'blur' => (height > 0 && width / height > 0.8 ? 'blur' : 'cover');

/**
 * Final ffmpeg arguments. Every segment is a separate `-ss -t -i` input of the same file (accurate seek, no timestamp
 * rewriting), so the graph needs no setpts. Output frame rate is whatever the source has: there is no -r and no fps filter.
 */
export function buildRenderArgs(plan: RenderPlan, io: { source: string; output: string; audioFile: string }): string[] {
  const n = plan.segments.length;
  const duration = segmentsDuration(plan.segments);
  const args: string[] = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y'];
  for (const segment of plan.segments) args.push('-ss', t3(segment.start), '-t', t3(segment.end - segment.start), '-i', io.source);
  args.push('-i', io.audioFile);
  const graph: string[] = [];
  for (let i = 0; i < n; i++) graph.push(reframe(i, plan.fit));
  graph.push(n > 1 ? `${Array.from({ length: n }, (_, i) => `[v${i}]`).join('')}concat=n=${n}:v=1:a=0,format=yuv420p[vout]` : '[v0]format=yuv420p[vout]');
  args.push('-filter_complex', graph.join(';'), '-map', '[vout]', '-map', `${n}:a`);
  args.push(
    '-t', t3(duration),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-maxrate', '10M', '-bufsize', '20M', '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-threads', '2',
    '-c:a', 'copy',
    // Privacy: drop everything the source carried (GPS, device, creation time, chapters, encoder tag). Nothing is written back.
    '-map_metadata', '-1', '-map_chapters', '-1', '-fflags', '+bitexact', '-flags:v', '+bitexact', '-flags:a', '+bitexact',
    '-movflags', '+faststart', io.output,
  );
  return args;
}

export class RenderPlanViolation extends Error {
  constructor(readonly code: 'FILTER_NOT_ALLOWED' | 'OPTION_NOT_ALLOWED' | 'CROP_NOT_ALLOWED' | 'SCALE_NOT_ALLOWED' | 'METADATA_NOT_ALLOWED' | 'SEGMENT_INVALID' | 'INPUT_NOT_ALLOWED', detail: string) {
    super(`REMIX_RENDER_${code}: ${detail}`);
  }
}

const OPTIONS_WITH_VALUE = new Set(['-t', '-c:v', '-preset', '-crf', '-maxrate', '-bufsize', '-pix_fmt', '-profile:v', '-threads', '-c:a', '-b:a', '-ar', '-ac', '-map', '-map_metadata', '-map_chapters', '-fflags', '-flags:v', '-flags:a', '-movflags', '-filter_complex', '-ss', '-i', '-f', '-loglevel']);
const SWITCHES = new Set(['-hide_banner', '-nostdin', '-nostats', '-y', '-an', '-vn']);

/** Filter names used in a filter_complex string (`name=args` or bare `name`, after the optional `[label]` prefix). */
export function filterNames(graph: string): string[] {
  return graph.split(';').flatMap(chain => chain.split(',')).map(part => part.replace(/\[[^\]]*\]/gu, '').trim()).filter(Boolean).map(part => part.split('=')[0]);
}

/** Throws unless every argument is part of the closed list. Called by the renderer before it starts ffmpeg, and by the tests. */
export function assertAllowedRenderArgs(args: readonly string[], plan?: Pick<RenderPlan, 'segments'>): void {
  const { w, h } = RENDER_FRAME;
  if (plan) for (const s of plan.segments) if (!(s.end > s.start) || s.start < 0 || !Number.isFinite(s.start + s.end)) throw new RenderPlanViolation('SEGMENT_INVALID', `${s.start}-${s.end}`);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '-filter_complex') {
      const graph = args[i + 1] ?? '';
      for (const name of filterNames(graph)) {
        if (FORBIDDEN_FILTERS.has(name) || !ALLOWED_FILTERS.has(name)) throw new RenderPlanViolation('FILTER_NOT_ALLOWED', name);
      }
      // crop is the reframe to the output size only: never a crop of arbitrary size/offset (that is a fingerprint trick).
      for (const match of graph.matchAll(/(?:^|[,;\]])crop=([^,;[\]]*)/gu)) if (match[1] !== `${w}:${h}`) throw new RenderPlanViolation('CROP_NOT_ALLOWED', match[1]);
      // scale only to the exact frame (the aspect rule is `force_original_aspect_ratio`), never to a "slightly different" size.
      for (const match of graph.matchAll(/(?:^|[,;\]])scale=([^,;[\]]*)/gu)) {
        if (!new RegExp(`^${w}:${h}:force_original_aspect_ratio=(increase|decrease)$`, 'u').test(match[1])) throw new RenderPlanViolation('SCALE_NOT_ALLOWED', match[1]);
      }
      i++;
      continue;
    }
    if (arg === '-map_metadata' || arg === '-map_chapters') {
      if (args[i + 1] !== '-1') throw new RenderPlanViolation('METADATA_NOT_ALLOWED', arg);
      i++; continue;
    }
    if (arg === '-f') {
      // formats: the null muxer of the measuring pass and lavfi silence for a source without sound; never an image/loop input
      if (!['null', 'lavfi'].includes(args[i + 1] ?? '')) throw new RenderPlanViolation('INPUT_NOT_ALLOWED', `-f ${args[i + 1]}`);
      if (args[i + 1] === 'lavfi' && !/^anullsrc=/u.test(args[i + 3] ?? '') && !(args[i + 2] === '-t' && /^anullsrc=/u.test(args[i + 5] ?? ''))) throw new RenderPlanViolation('INPUT_NOT_ALLOWED', 'lavfi');
      i++; continue;
    }
    if (arg.startsWith('-metadata') || arg === '-r' || arg === '-vf' || arg === '-af' || arg === '-fps_mode' || arg === '-vsync' || arg === '-itsscale' || arg === '-itsoffset' || arg === '-vf:v' || arg === '-s:v' || arg === '-aspect' || arg === '-loop') {
      throw new RenderPlanViolation('OPTION_NOT_ALLOWED', arg);
    }
    if (OPTIONS_WITH_VALUE.has(arg)) { i++; continue; }
    if (SWITCHES.has(arg)) continue;
    if (arg === '-') continue; // ffmpeg's null-muxer output of the measuring pass
    if (arg.startsWith('-')) throw new RenderPlanViolation('OPTION_NOT_ALLOWED', arg);
    // A bare value is the output path; everything else was consumed with its option.
  }
}

/** Cut + join of the audio of the segments (shared by the measuring pass and the final pass). */
function audioJoin(segments: RenderSegment[]): string[] {
  const n = segments.length;
  const parts = Array.from({ length: n }, (_, i) => `[${i}:a]aresample=48000[a${i}]`);
  parts.push(n > 1 ? `${Array.from({ length: n }, (_, i) => `[a${i}]`).join('')}concat=n=${n}:v=0:a=1[acat]` : '[a0]aformat=sample_rates=48000[acat]');
  return parts;
}

/**
 * First pass of the two-pass loudnorm on exactly what the render will contain. `apad` first, as in `processReel`
 * (src/lib/video.ts): loudnorm holds back the tail, padding keeps the last word from being clipped.
 */
export function buildLoudnessMeasureArgs(plan: Pick<RenderPlan, 'segments'>, source: string): string[] {
  const args = ['-hide_banner', '-nostdin', '-nostats', '-loglevel', 'info', '-y'];
  for (const s of plan.segments) args.push('-ss', t3(s.start), '-t', t3(s.end - s.start), '-i', source);
  const parts = audioJoin(plan.segments);
  parts.push(`[acat]apad=pad_dur=6,loudnorm=I=${TARGET_LUFS}:TP=-1.5:LRA=11:print_format=json[aout]`);
  args.push('-filter_complex', parts.join(';'), '-map', '[aout]', '-f', 'null', '-');
  return args;
}

export type Loudness = { measuredI: number; measuredTP: number; measuredLRA: number; measuredThresh: number; offset: number };

/**
 * Audio-only pass: cut + join the same segments, safe loudnorm (apad → linear loudnorm → atrim back to the length), soft seam
 * for loops, AAC 48 kHz stereo. `loudness` null (silent or odd audio): the level stays as it is.
 */
export function buildAudioArgs(plan: Pick<RenderPlan, 'segments' | 'loopSeam'> & { loudness: Loudness | null }, io: { source: string; output: string }): string[] {
  const duration = segmentsDuration(plan.segments);
  const args = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y'];
  for (const s of plan.segments) args.push('-ss', t3(s.start), '-t', t3(s.end - s.start), '-i', io.source);
  const parts = audioJoin(plan.segments);
  const chain: string[] = [];
  if (plan.loudness) {
    const l = plan.loudness;
    chain.push('apad=pad_dur=6', `loudnorm=I=${TARGET_LUFS}:TP=-1.5:LRA=11:measured_I=${l.measuredI}:measured_TP=${l.measuredTP}:measured_LRA=${l.measuredLRA}:measured_thresh=${l.measuredThresh}:offset=${l.offset}:linear=true`, 'aresample=48000');
  }
  chain.push(`atrim=0:${t3(duration)}`);
  if (plan.loopSeam) chain.push('afade=t=in:d=0.03', `afade=t=out:st=${t3(Math.max(0, duration - 0.05))}:d=0.05`);
  parts.push(`[acat]${chain.join(',')}[aout]`);
  args.push('-filter_complex', parts.join(';'), '-map', '[aout]', '-t', t3(duration), '-vn', '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2', '-map_metadata', '-1', '-map_chapters', '-1', '-fflags', '+bitexact', '-flags:a', '+bitexact', io.output);
  return args;
}

/** A source without sound: a silent stereo track of the variant's length, so the editor always gets audio. */
export function buildSilentAudioArgs(durationSec: number, output: string): string[] {
  return ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-f', 'lavfi', '-t', t3(durationSec), '-i', 'anullsrc=r=48000:cl=stereo', '-c:a', 'aac', '-b:a', '64k', '-ar', '48000', '-ac', '2', '-map_metadata', '-1', output];
}

/** The `loudnorm=print_format=json` block at the end of stderr; null when absent or the audio is (near) silent. */
export function parseLoudnorm(stderr: string): Loudness | null {
  const start = stderr.lastIndexOf('{');
  if (start < 0) return null;
  try {
    const raw = JSON.parse(stderr.slice(start, stderr.indexOf('}', start) + 1)) as Record<string, string>;
    const read = (key: string) => Number(raw[key]);
    const result = { measuredI: read('input_i'), measuredTP: read('input_tp'), measuredLRA: read('input_lra'), measuredThresh: read('input_thresh'), offset: read('target_offset') };
    return Object.values(result).every(Number.isFinite) && result.measuredI > -70 ? result : null;
  } catch { return null; }
}
