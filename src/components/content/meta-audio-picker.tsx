"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { api, ApiError, errorMessage } from "@/lib/api-client";
import { InfoTip } from "@/components/ui/info-tip";

export type PickedAudio = { id: string; title: string; artist?: string; type?: "music" | "original_sound"; audioVolume?: number; videoVolume?: number; fallbackWithoutAudio?: boolean };
type Item = { id: string; title: string; artist: string | null; durationMs: number | null; type: "music" | "original_sound"; previewUrl: string | null; artwork: string | null; username: string | null };
type Biz = "polar" | "homestory";

const clock = (ms: number | null) => (ms ? `${Math.floor(ms / 60000)}:${String(Math.round((ms % 60000) / 1000)).padStart(2, "0")}` : "");

/**
 * «Музыка Instagram» for a Reel (Instagram Audio API). The parent stores the choice (`onChange` → PATCH of the post);
 * nothing is published from here. Trending by default, search by words, preview when Meta gives a link, choose / clear.
 */
export function MetaAudioPicker({ business, value, onChange, disabled, busy }: {
  business: Biz; value: PickedAudio | null; onChange: (v: PickedAudio | null) => void | Promise<unknown>; disabled?: boolean; busy?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<"music" | "original_sound">("music");
  const [q, setQ] = useState("");
  const [items, setItems] = useState<Item[] | null>(null);
  const [trending, setTrending] = useState(true);
  const [err, setErr] = useState<{ text: string; denied: boolean } | null>(null);
  const [loading, setLoading] = useState(false);
  const [playing, setPlaying] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const seq = useRef(0);

  const search = useCallback(async (query: string, t: "music" | "original_sound") => {
    const n = ++seq.current;
    setLoading(true); setErr(null);
    try {
      const r = await api<{ items: Item[]; trending: boolean }>(`/api/content/meta-audio?business=${business}&type=${t}${query.trim() ? `&q=${encodeURIComponent(query.trim())}` : ""}`);
      if (n !== seq.current) return;
      setItems(r.items); setTrending(r.trending);
    } catch (e) {
      if (n !== seq.current) return;
      setItems([]);
      setErr({ text: errorMessage(e), denied: e instanceof ApiError && e.code === "audio_permission" });
    } finally { if (n === seq.current) setLoading(false); }
  }, [business]);

  useEffect(() => { if (open) void search("", type); }, [open, type, search]);
  // search as you type, after a short pause
  useEffect(() => {
    if (!open || !q) return;
    const t = setTimeout(() => void search(q, type), 500);
    return () => clearTimeout(t);
  }, [q, open, type, search]);
  useEffect(() => () => { audio.current?.pause(); }, []);

  function toggle(it: Item) {
    const a = audio.current;
    if (!a || !it.previewUrl) return;
    if (playing === it.id) { a.pause(); setPlaying(null); return; }
    a.src = it.previewUrl;
    a.play().then(() => setPlaying(it.id), () => { setPlaying(null); setErr({ text: "Не получилось проиграть отрывок: ссылка Meta устарела. Обновите список.", denied: false }); });
  }
  const choose = (it: Item) => {
    audio.current?.pause(); setPlaying(null);
    void onChange({ id: it.id, title: it.title, ...(it.artist ? { artist: it.artist } : {}), type: it.type, audioVolume: value?.audioVolume, videoVolume: value?.videoVolume, fallbackWithoutAudio: value?.fallbackWithoutAudio });
    setOpen(false);
  };

  // volume sliders: local while dragging, saved after a pause
  const [av, setAv] = useState(value?.audioVolume ?? 100), [vv, setVv] = useState(value?.videoVolume ?? 100);
  useEffect(() => { setAv(value?.audioVolume ?? 100); setVv(value?.videoVolume ?? 100); }, [value?.id, value?.audioVolume, value?.videoVolume]);
  const send = useRef(onChange), sent = useRef("");
  send.current = onChange;
  useEffect(() => {
    if (!value || (av === (value.audioVolume ?? 100) && vv === (value.videoVolume ?? 100))) { sent.current = ""; return; }
    const key = `${value.id}|${av}|${vv}`;
    if (sent.current === key) return;
    const t = setTimeout(() => { sent.current = key; void send.current({ ...value, audioVolume: av, videoVolume: vv }); }, 700);
    return () => clearTimeout(t);
  }, [av, vv, value]);

  return (
    <section className="card space-y-3 p-3" data-testid="meta-audio" aria-label="Музыка Instagram">
      <audio ref={audio} preload="none" onEnded={() => setPlaying(null)} className="hidden" />
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="h2 flex-1">Музыка Instagram</h3>
        {!disabled && <button type="button" className="btn-ghost min-h-[44px]" onClick={() => setOpen((o) => !o)} aria-expanded={open} data-testid="meta-audio-toggle">{open ? "Закрыть список" : value ? "Сменить трек" : "Выбрать трек"}</button>}
      </div>
      <p className="text-xs text-muted">Каталог Meta для приложений: он может отличаться от Instagram.
        <InfoTip label="О каталоге" text="Это музыка, которую Meta разрешила использовать в сторонних приложениях: нужного трека здесь может не быть. Трек добавляется при публикации Reels. Прослушать готовый ролик с ним в панели нельзя: Meta такой предпросмотр не даёт." /></p>

      {value ? (
        <div className="space-y-3 rounded-lg border border-line p-3" data-testid="meta-audio-chosen">
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-0 flex-1"><div className="truncate text-sm font-bold">{value.title}</div>{value.artist && <div className="truncate text-xs text-muted">{value.artist}</div>}</div>
            {!disabled && <button type="button" className="btn-quiet min-h-[44px]" disabled={busy} onClick={() => void onChange(null)} data-testid="meta-audio-clear">Убрать музыку</button>}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-sm"><span className="label !mb-0.5 flex justify-between"><span>Громкость трека</span><span className="tabular-nums">{av}%</span></span>
              <input type="range" className="h-8 w-full accent-primary" min={0} max={100} step={5} value={av} disabled={disabled} onChange={(e) => setAv(Number(e.target.value))} aria-label="Громкость трека" /></label>
            <label className="block text-sm"><span className="label !mb-0.5 flex justify-between"><span>Громкость звука видео</span><span className="tabular-nums">{vv}%</span></span>
              <input type="range" className="h-8 w-full accent-primary" min={0} max={100} step={5} value={vv} disabled={disabled} onChange={(e) => setVv(Number(e.target.value))} aria-label="Громкость звука видео" /></label>
          </div>
          <p className="text-xs text-muted">100% и 100% — всё звучит как есть. Звук видео 0% — трек его заменит.</p>
          <label className="flex min-h-[44px] items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5 h-5 w-5" checked={Boolean(value.fallbackWithoutAudio)} disabled={disabled || busy} onChange={(e) => void onChange({ ...value, fallbackWithoutAudio: e.target.checked })} data-testid="meta-audio-fallback" />
            <span>Если Meta не примет трек, опубликовать Reels без музыки<span className="block text-xs text-muted">Без галочки публикация остановится и скажет, почему.</span></span></label>
          <p className="text-xs text-muted">После изменения пост нужно согласовать заново: музыка входит в то, что вы одобряете.</p>
        </div>
      ) : !open && <p className="text-sm text-muted" data-testid="meta-audio-none">Музыка не выбрана: Reels выйдет со звуком самого ролика.</p>}

      {open && !disabled && (
        <div className="space-y-2" data-testid="meta-audio-search">
          <div className="flex flex-wrap items-end gap-2">
            <label className="block min-w-[180px] flex-1"><span className="label !mb-0.5">Поиск по названию или исполнителю</span>
              <input className="input" value={q} maxLength={100} placeholder="Пусто — популярное сейчас" onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void search(q, type); }} /></label>
            <div className="flex gap-1" role="group" aria-label="Тип звука">
              {([["music", "Музыка"], ["original_sound", "Оригинальный звук"]] as const).map(([k, label]) => <button key={k} type="button" className={clsx("chip min-h-[44px]", type === k ? "bg-primary text-white" : "bg-stone-2")} aria-pressed={type === k} onClick={() => setType(k)}>{label}</button>)}
            </div>
          </div>
          {loading ? (
            <div className="space-y-2" aria-busy="true" aria-label="Загружаю звуки">{[0, 1, 2].map((i) => <div key={i} className="h-12 animate-pulse rounded-lg bg-stone-2" />)}</div>
          ) : err ? (
            <div role="alert" className="rounded-lg border border-bad/30 p-3 text-sm" data-testid="meta-audio-error">
              <p className="font-bold text-bad-text">{err.denied ? "Нет доступа к библиотеке звуков Meta" : err.text}</p>
              {err.denied && <p className="mt-1 text-muted">Приложению Meta не выданы права на каталог звуков или аккаунт подключён не через Facebook. Выбрать трек здесь нельзя; Reels можно опубликовать без музыки или добавить музыку в самом приложении Instagram. Что нужно сделать владельцу: права <b>instagram_basic</b> и <b>instagram_content_publish</b>, вход через Facebook.</p>}
              <button type="button" className="btn-ghost mt-2 min-h-[44px]" onClick={() => void search(q, type)}>Повторить</button>
            </div>
          ) : items && items.length === 0 ? (
            <p className="rounded-lg border border-dashed border-line p-3 text-sm text-muted" data-testid="meta-audio-empty">{q.trim() ? "Ничего не найдено в каталоге Meta. Попробуйте другое слово: в приложении Instagram этот трек может быть." : "Meta сейчас не вернула популярное. Попробуйте поиск."}</p>
          ) : (
            <>
              <p className="text-xs font-semibold text-muted">{trending ? "Популярное сейчас" : "Найдено"}</p>
              <ul className="max-h-[360px] divide-y divide-line overflow-auto rounded-lg border border-line" data-testid="meta-audio-list">
                {(items ?? []).map((it) => (
                  <li key={it.id} className={clsx("flex flex-wrap items-center gap-2 p-2", value?.id === it.id && "bg-primary/5")} data-testid="meta-audio-row">
                    {it.artwork ? <img src={it.artwork} alt="" className="h-10 w-10 shrink-0 rounded object-cover" referrerPolicy="no-referrer" /> : <div className="h-10 w-10 shrink-0 rounded bg-stone-2" aria-hidden />}
                    <div className="min-w-0 flex-1"><div className="truncate text-sm font-semibold">{it.title}</div><div className="truncate text-xs text-muted">{[it.artist ?? it.username, clock(it.durationMs)].filter(Boolean).join(" · ")}</div></div>
                    {it.previewUrl
                      ? <button type="button" className="btn-ghost min-h-[44px] min-w-[44px] !px-2" onClick={() => toggle(it)} aria-label={playing === it.id ? `Пауза: ${it.title}` : `Слушать: ${it.title}`}>{playing === it.id ? "❚❚" : "▶"}</button>
                      : <span className="text-xs text-muted">нет отрывка</span>}
                    <button type="button" className="btn-primary min-h-[44px]" disabled={busy || value?.id === it.id} onClick={() => choose(it)} data-testid="meta-audio-choose">{value?.id === it.id ? "Выбран" : "Выбрать"}</button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </section>
  );
}
