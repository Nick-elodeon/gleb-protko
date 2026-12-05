"use client";
import { useRef } from "react";
import Link from "next/link";
import { DEFAULT_MUSIC } from "@/lib/video-editor/doc";
import { decodeAudio } from "@/lib/video-editor/client/media";
import { musicKey, putFile } from "@/lib/video-editor/client/idb";
import { LICENSE_NOTE, MusicLibrary } from "../music-library";
import type { Ed } from "./ed";

const MAX_MUSIC_BYTES = 30 * 1024 * 1024;

export function AudioPanel({ ed, removeMusic }: { ed: Ed; removeMusic: () => Promise<void> }) {
  const input = useRef<HTMLInputElement>(null);
  const m = ed.proj.music;
  const patch = (x: Partial<NonNullable<typeof m>>) => ed.setProj((p) => ({ ...p, music: { name: p.music?.name ?? "", ...DEFAULT_MUSIC, ...p.music, ...x } }));
  /** The track of this browser only: the reference to the library is dropped. */
  async function pick(f: File) {
    if (f.size > MAX_MUSIC_BYTES) { ed.say("Трек больше 30 МБ.", "bad"); return; }
    const a = await decodeAudio(f);
    if (!a) { ed.say("Не удалось прочитать этот аудиофайл. Подойдут MP3, M4A, WAV.", "bad"); return; }
    await putFile(musicKey(ed.projectId), f);
    ed.setMusic(a);
    patch({ name: f.name.slice(0, 200), trackId: undefined });
    ed.say("Трек добавлен. Он остаётся в этом браузере и попадёт только в готовое видео.", "ok");
  }
  const fromLibrary = Boolean(m?.trackId);
  return (
    <section className="card space-y-3 p-3" data-testid="audio-panel">
      <h3 className="h2">Музыка</h3>
      <p className="text-xs text-muted">Трек подмешивается при экспорте: плавное начало и конец, тише во время речи. {LICENSE_NOTE}</p>

      <div className="space-y-2" data-testid="music-from-library">
        <div className="flex flex-wrap items-center gap-2">
          <h4 className="text-sm font-bold">Библиотека {ed.project.businessName}</h4>
          <Link href="/content/video/music" className="text-xs font-bold text-primary">Управлять библиотекой</Link>
        </div>
        <p className="text-xs text-muted">Треки хранятся на сервере: выбранный трек откроется на любом устройстве.</p>
        <MusicLibrary business={ed.project.business} canWrite={ed.canWrite} mode="pick" selectedId={m?.trackId ?? null}
          onPick={(t) => { patch({ name: t.name.slice(0, 200), trackId: t.id }); ed.say(`Трек «${t.name}» выбран.`, "ok"); }} />
        {ed.musicLoading && <p className="text-xs text-muted" role="status">Загружаю трек из библиотеки…</p>}
        {ed.musicError && <p className="text-sm text-warn-text" role="alert" data-testid="music-fetch-error">{ed.musicError}</p>}
      </div>

      <div className="space-y-1 border-t border-line pt-3">
        <h4 className="text-sm font-bold">Свой файл в браузере</h4>
        <p className="text-xs text-muted">Хранится только в этом браузере и не попадёт в библиотеку.</p>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn-ghost min-h-[44px]" disabled={!ed.canWrite} onClick={() => input.current?.click()}>{ed.music && !fromLibrary ? "Заменить файл" : "Выбрать файл"}</button>
          <input ref={input} type="file" accept="audio/*" hidden data-testid="music-input" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void pick(f); }} />
          {m?.name && <span className="text-sm">{m.name}{fromLibrary && <span className="ml-2 text-xs text-muted">— из библиотеки</span>}{!ed.music && !fromLibrary && <span className="ml-2 text-xs text-warn-text">— подключите файл заново: его нет в этом браузере</span>}</span>}
          {m && ed.canWrite && <button type="button" className="btn-quiet min-h-[44px]" onClick={() => { if (!fromLibrary) void removeMusic(); else ed.setMusic(null); ed.setProj((p) => { const { music: _m, ...rest } = p; void _m; return rest as typeof p; }); }}>Убрать музыку</button>}
        </div>
      </div>

      {m && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Slider label="Громкость музыки" value={m.volume} min={0} max={1} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => patch({ volume: v })} disabled={!ed.canWrite} />
          <Slider label="Плавное начало, с" value={m.fadeIn} min={0} max={5} step={0.5} fmt={(v) => `${v} с`} onChange={(v) => patch({ fadeIn: v })} disabled={!ed.canWrite} />
          <Slider label="Плавный конец, с" value={m.fadeOut} min={0} max={5} step={0.5} fmt={(v) => `${v} с`} onChange={(v) => patch({ fadeOut: v })} disabled={!ed.canWrite} />
          <div>
            <label className="flex min-h-[44px] items-center gap-2 text-sm"><input type="checkbox" className="h-5 w-5" checked={m.duck} disabled={!ed.canWrite} onChange={(e) => patch({ duck: e.target.checked })} /> Тише во время речи</label>
            <Slider label="Громкость под речью" value={m.duckLevel} min={0} max={1} step={0.05} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => patch({ duckLevel: v })} disabled={!ed.canWrite || !m.duck} />
          </div>
        </div>
      )}
    </section>
  );
}

function Slider({ label, value, min, max, step, fmt, onChange, disabled }: { label: string; value: number; min: number; max: number; step: number; fmt: (v: number) => string; onChange: (v: number) => void; disabled?: boolean }) {
  return (
    <label className="block text-sm"><span className="label !mb-0.5 flex justify-between"><span>{label}</span><span className="tabular-nums">{fmt(value)}</span></span>
      <input type="range" className="h-8 w-full accent-primary" min={min} max={max} step={step} value={value} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))} /></label>
  );
}
