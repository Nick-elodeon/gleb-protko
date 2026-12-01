/** Pure parsers for ffmpeg output and PCM analysis (порт Social Assist media-facts.ts); the run feeds them real output, the tests fixtures. */

/** `showinfo` lines of frames selected by `select=gt(scene,x)`; cuts closer than `minScene` seconds are merged. */
export function parseSceneCuts(stderr: string, minScene = 0.8): number[] {
  const cuts: number[] = [];
  for (const match of stderr.matchAll(/pts_time:\s*([0-9]+(?:\.[0-9]+)?)/gu)) {
    const t = Number(match[1]);
    if (Number.isFinite(t) && t > 0.3 && (!cuts.length || t - cuts[cuts.length - 1] >= minScene)) cuts.push(Math.round(t * 100) / 100);
  }
  return cuts;
}

/** RMS level in dBFS per `stepSec` window of mono PCM (-90 floor). */
export function rmsDbWindows(pcm: Float32Array, sampleRate: number, stepSec: number): number[] {
  const size = Math.max(1, Math.round(sampleRate * stepSec));
  const out: number[] = [];
  for (let start = 0; start < pcm.length; start += size) {
    const end = Math.min(pcm.length, start + size);
    let sum = 0;
    for (let i = start; i < end; i++) sum += pcm[i] * pcm[i];
    const rms = Math.sqrt(sum / Math.max(1, end - start));
    out.push(rms > 1e-5 ? Math.max(-90, Math.round(20 * Math.log10(rms) * 10) / 10) : -90);
  }
  return out;
}
