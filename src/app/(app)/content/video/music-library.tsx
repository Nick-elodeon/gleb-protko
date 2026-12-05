"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { api, errorMessage } from "@/lib/api-client";
import { ConfirmDialog } from "@/components/ui/confirm";
import { decodeAudio } from "@/lib/video-editor/client/media";
import { musicUrl } from "@/lib/video-editor/client/music";

export type Track = { id: string; name: string; tags: string[]; durationSec: number | null; bytes: number; isDefault: boolean };
type Biz = "polar" | "homestory";

const MAX_BYTES = 30 * 1024 * 1024;
const clock = (s: number | null) => (s ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}` : "");
export const LICENSE_NOTE = "Лицензию на музыку проверяете вы: загружайте только те треки, которые можно использовать в рекламе и соцсетях.";

/**
 * Music library of one business. `pick` mode (editor): choose a track for the project, upload a new one straight into the library.
 * `manage` mode (library page): rename, tags, default, delete. Both: play preview, tag filter, empty / loading / error states.
 */
export function MusicLibrary({ business, canWrite, mode, selectedId, onPick, onChanged }: {
  business: Biz; canWrite: boolean; mode: "pick" | "manage"; selectedId?: string | null; onPick?: (t: Track) => void; onChanged?: (tracks: Track[]) => void;
}) {
  const [tracks, setTracks] = useState<Track[] | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [playing, setPlaying] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [tagsDraft, setTagsDraft] = useState("");
  const [edit, setEdit] = useState<{ id: string; name: string; tags: string } | null>(null);
  const [del, setDel] = useState<Track | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<{ tracks: Track[] }>(`/api/video/music?business=${business}`);
      setTracks(r.tracks); setErr(""); onChanged?.(r.tracks);
    } catch (e) { setErr(errorMessage(e)); setTracks((t) => t ?? []); }
  }, [business, onChanged]);
  useEffect(() => { setTracks(null); void load(); }, [load]);
  useEffect(() => () => { audio.current?.pause(); }, []);

  function toggle(t: Track) {
    const a = audio.current;
    if (!a) return;
    if (playing === t.id) { a.pause(); setPlaying(null); return; }
    a.src = musicUrl(t.id);
    a.play().then(() => setPlaying(t.id), () => { setPlaying(null); setErr("Не получилось проиграть трек. Проверьте звук и повторите."); });
  }

  async function upload(f: File) {
    setErr("");
    if (f.size > MAX_BYTES) { setErr("Трек больше 30 МБ."); return; }
    setBusy(true);
    try {
      const dec = await decodeAudio(f);
      if (!dec) { setErr("Не удалось прочитать этот аудиофайл. Подойдут MP3, M4A, WAV, AAC, OGG."); return; }
      const fd = new FormData();
      fd.set("business", business); fd.set("file", f); fd.set("durationSec", String(dec.seconds));
      if (tagsDraft.trim()) fd.set("tags", tagsDraft);
      const r = await api<{ track: Track }>("/api/video/music", { method: "POST", body: fd });
      setTagsDraft("");
      await load();
      if (mode === "pick") onPick?.(r.track);
    } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  }

  async function patch(id: string, body: Record<string, unknown>) {
    setBusy(true); setErr("");
    try { await api(`/api/video/music/${id}`, { method: "PATCH", body }); await load(); setEdit(null); } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  }

  const allTags = useMemo(() => Array.from(new Set((tracks ?? []).flatMap((t) => t.tags))).sort((a, b) => a.localeCompare(b, "ru")), [tracks]);
  const shown = (tracks ?? []).filter((t) => !filter || t.tags.includes(filter));

  return (
    <div className="space-y-3" data-testid="music-library">
      <audio ref={audio} preload="none" onEnded={() => setPlaying(null)} onPause={() => setPlaying((p) => (audio.current?.ended ? null : p))} className="hidden" />
      {allTags.length > 0 && (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Фильтр по настроению">
          <button type="button" className={clsx("chip min-h-[32px]", !filter ? "bg-primary text-white" : "bg-stone-2")} aria-pressed={!filter} onClick={() => setFilter("")}>Все</button>
          {allTags.map((tg) => <button key={tg} type="button" className={clsx("chip min-h-[32px]", filter === tg ? "bg-primary text-white" : "bg-stone-2")} aria-pressed={filter === tg} onClick={() => setFilter(filter === tg ? "" : tg)}>{tg}</button>)}
        </div>
      )}
      {tracks === null ? (
        <div className="space-y-2" aria-busy="true" aria-label="Загружаю библиотеку">{[0, 1, 2].map((i) => <div key={i} className="h-12 animate-pulse rounded-lg bg-stone-2" />)}</div>
      ) : shown.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line p-4 text-sm text-muted" data-testid="music-empty">
          {tracks.length === 0 ? "В библиотеке пока нет треков." + (canWrite ? " Загрузите первый: он будет доступен на любом устройстве и станет основным." : "") : "Нет треков с таким настроением."}
        </p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line" data-testid="music-list">
          {shown.map((t) => (
            <li key={t.id} className={clsx("flex flex-wrap items-center gap-2 p-2", selectedId === t.id && "bg-primary/5")} data-testid="music-row">
              <button type="button" className="btn-ghost min-h-[44px] min-w-[44px] !px-2" onClick={() => toggle(t)} aria-label={playing === t.id ? `Пауза: ${t.name}` : `Слушать: ${t.name}`} data-testid="music-play">{playing === t.id ? "❚❚" : "▶"}</button>
              <div className="min-w-0 flex-1">
                {edit?.id === t.id ? (
                  <div className="flex flex-wrap gap-2">
                    <input className="input min-w-[160px] flex-1" value={edit.name} maxLength={120} aria-label="Название трека" onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
                    <input className="input min-w-[160px] flex-1" value={edit.tags} maxLength={120} placeholder="настроение через запятую" aria-label="Настроение" onChange={(e) => setEdit({ ...edit, tags: e.target.value })} />
                    <button type="button" className="btn-primary min-h-[44px]" disabled={busy || !edit.name.trim()} onClick={() => void patch(t.id, { name: edit.name, tags: edit.tags.split(/[,;]/u).map((x) => x.trim()).filter(Boolean) })}>Сохранить</button>
                    <button type="button" className="btn-quiet min-h-[44px]" onClick={() => setEdit(null)}>Отмена</button>
                  </div>
                ) : (
                  <>
                    <div className="truncate text-sm font-semibold">{t.name}{t.isDefault && <span className="chip ml-2 bg-ok/10 text-ok-text" data-testid="music-default">Основной</span>}</div>
                    <div className="flex flex-wrap items-center gap-1 text-xs text-muted">{clock(t.durationSec)}{t.durationSec ? " · " : ""}{(t.bytes / 1048576).toFixed(1)} МБ{t.tags.map((tg) => <span key={tg} className="chip bg-stone-2">{tg}</span>)}</div>
                  </>
                )}
              </div>
              {edit?.id !== t.id && mode === "pick" && onPick && (
                <button type="button" className={clsx("min-h-[44px]", selectedId === t.id ? "btn-ghost" : "btn-primary")} disabled={!canWrite || selectedId === t.id} onClick={() => onPick(t)} data-testid="music-pick">{selectedId === t.id ? "Выбран" : "Выбрать"}</button>
              )}
              {edit?.id !== t.id && mode === "manage" && canWrite && (
                <div className="flex flex-wrap gap-1">
                  {!t.isDefault && <button type="button" className="btn-ghost min-h-[44px]" disabled={busy} onClick={() => void patch(t.id, { isDefault: true })} data-testid="music-make-default">Сделать основным</button>}
                  {t.isDefault && <button type="button" className="btn-quiet min-h-[44px]" disabled={busy} onClick={() => void patch(t.id, { isDefault: false })}>Снять «основной»</button>}
                  <button type="button" className="btn-quiet min-h-[44px]" onClick={() => setEdit({ id: t.id, name: t.name, tags: t.tags.join(", ") })}>Изменить</button>
                  <button type="button" className="btn-quiet min-h-[44px] text-bad-text" onClick={() => setDel(t)}>Удалить</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {canWrite && (
        <div className="flex flex-wrap items-end gap-2">
          <label className="block min-w-[200px] flex-1"><span className="label !mb-0.5">Настроение нового трека (необязательно)</span>
            <input className="input" value={tagsDraft} maxLength={120} placeholder="например: спокойная, энергичная" onChange={(e) => setTagsDraft(e.target.value)} /></label>
          <button type="button" className="btn-ghost min-h-[44px]" disabled={busy} onClick={() => input.current?.click()} data-testid="music-upload-btn">{busy ? "Загружаю…" : "Загрузить трек в библиотеку"}</button>
          <input ref={input} type="file" accept="audio/*,.mp3,.m4a,.wav,.aac,.ogg" hidden data-testid="music-library-input" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void upload(f); }} />
        </div>
      )}
      <p className="text-xs text-muted">{LICENSE_NOTE} MP3, M4A, WAV, AAC или OGG до 30 МБ.</p>
      {err && <p role="alert" className="text-sm text-bad-text" data-testid="music-error">{err}</p>}
      <ConfirmDialog open={!!del} onClose={() => setDel(null)} busy={busy} title="Удалить трек из библиотеки?" description={del ? `«${del.name}» исчезнет из списка. Ролики, где он выбран, попросят выбрать другой трек.` : ""} confirmLabel="Удалить"
        onConfirm={async () => {
          if (!del) return;
          setBusy(true);
          try { await api(`/api/video/music/${del.id}`, { method: "DELETE" }); if (playing === del.id) { audio.current?.pause(); setPlaying(null); } setDel(null); await load(); } catch (e) { setErr(errorMessage(e)); setDel(null); } finally { setBusy(false); }
        }} />
    </div>
  );
}
