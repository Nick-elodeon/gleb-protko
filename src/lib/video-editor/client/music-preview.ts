"use client";
/**
 * The music under the preview: the same mix as the export (volume, fades, ducking under speech, hand-lowered stretches,
 * muted inserts) laid on the OUTPUT timeline, played by Web Audio in step with the player. Built once per change, on play.
 */
import { useEffect, useMemo, useRef } from "react";
import { mixAudio, speechInOutput, type Span } from "../audio";
import type { DecodedAudio } from "./media";
import type { MusicSettings } from "../doc";
import type { TimeMap } from "@/lib/montage/time-map";

type Input = {
  music: DecodedAudio | null; settings: MusicSettings | undefined; map: TimeMap | null; duration: number;
  speech: readonly Span[] | undefined; dips: readonly (Span & { level: number })[]; mute: readonly Span[];
  playing: boolean; outT: number;
};

export function useMusicPreview(i: Input) {
  const ctx = useRef<AudioContext | null>(null);
  const node = useRef<{ src: AudioBufferSourceNode; startedAt: number; offset: number } | null>(null);
  const outDur = i.map?.outputDuration ?? i.duration;
  const key = useMemo(() => JSON.stringify([i.settings, i.dips, i.mute, i.map?.kept, outDur, i.speech?.length]), [i.settings, i.dips, i.mute, i.map, outDur, i.speech]);
  const built = useRef<{ key: string; music: DecodedAudio; buf: AudioBuffer } | null>(null);

  const bufferFor = (ac: AudioContext): AudioBuffer | null => {
    if (!i.music || !i.settings || i.settings.volume <= 0) return null;
    if (built.current && built.current.key === key && built.current.music === i.music) return built.current.buf;
    const rate = i.music.rate;
    const kept = i.map?.kept ?? [{ sourceStart: 0, sourceEnd: i.duration, outputStart: 0, outputEnd: i.duration }];
    const silent = Array.from({ length: Math.min(2, i.music.channels.length) }, () => new Float32Array(Math.ceil(i.duration * rate)));
    const mixed = mixAudio({
      voice: silent, rate, kept, outputDuration: outDur, music: i.music.channels, settings: i.settings,
      speech: i.settings.duck ? speechInOutput(i.speech ?? [], kept) : undefined, dips: i.dips, mute: i.mute,
    });
    const buf = ac.createBuffer(mixed.length, mixed[0].length, rate);
    mixed.forEach((ch, k) => buf.copyToChannel(ch as Float32Array<ArrayBuffer>, k));
    built.current = { key, music: i.music, buf };
    return buf;
  };
  const stop = () => { try { node.current?.src.stop(); } catch { /* already stopped */ } node.current = null; };
  const start = () => {
    stop();
    if (!i.music) return;
    const ac = (ctx.current ??= new AudioContext());
    void ac.resume().catch(() => undefined);
    const buf = bufferFor(ac);
    if (!buf || i.outT >= outDur - 0.05) return;
    const src = ac.createBufferSource();
    src.buffer = buf; src.connect(ac.destination);
    src.start(0, Math.max(0, i.outT));
    node.current = { src, startedAt: ac.currentTime, offset: i.outT };
  };

  // play / pause / any change of the mix restarts the music at the playhead
  useEffect(() => {
    if (i.playing) start(); else stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- restart only on play state and mix changes
  }, [i.playing, key, i.music]);
  // a jump of the playhead (seek, a cut skipped) moves the music with it
  useEffect(() => {
    const n = node.current, ac = ctx.current;
    if (!i.playing || !n || !ac) return;
    const pos = n.offset + (ac.currentTime - n.startedAt);
    if (Math.abs(pos - i.outT) > 0.3) start();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- drift check on every playhead tick
  }, [i.outT]);
  useEffect(() => () => { stop(); void ctx.current?.close().catch(() => undefined); }, []);
}
