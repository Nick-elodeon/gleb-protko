"use client";
import { useRef, useState } from "react";
import { api, errorMessage } from "@/lib/api-client";
import { MusicLibrary } from "./music-library";

type T = { id: string; title: string; creator: string; license: string; durationSec: number | null; url: string; landing: string };

/** Free music from the open catalogue (CC0 / CC BY): listen, add to the library. CC BY tracks put their author into the caption. */
export function MusicCatalog({ business, onAdded }: { business: "polar" | "homestory"; onAdded: () => void }) {
  const [q, setQ] = useState(business === "polar" ? "chill electronic" : "acoustic");
  const [list, setList] = useState<T[] | null>(null);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [added, setAdded] = useState<string[]>([]);
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState<string | null>(null);

  async function search() {
    setBusy("search"); setErr("");
    try { setList((await api<{ tracks: T[] }>(`/api/video/music/catalog?q=${encodeURIComponent(q)}`)).tracks); }
    catch (e) { setErr(errorMessage(e)); } finally { setBusy(""); }
  }
  async function add(t: T) {
    setBusy(t.id); setErr("");
    try { await api("/api/video/music/catalog", { method: "POST", body: { business, id: t.id } }); setAdded((a) => [...a, t.id]); onAdded(); }
    catch (e) { setErr(errorMessage(e)); } finally { setBusy(""); }
  }
  function play(t: T) {
    const a = audio.current; if (!a) return;
    if (playing === t.id) { a.pause(); setPlaying(null); return; }
    a.src = `/api/video/music/catalog/preview?id=${t.id}`; void a.play().catch(() => setPlaying(null)); setPlaying(t.id);
  }
  return (
    <section className="card space-y-3 p-4" aria-label="Бесплатная музыка" data-testid="music-catalog">
      <audio ref={audio} preload="none" onEnded={() => setPlaying(null)} className="hidden" />
      <div>
        <h2 className="text-base font-bold">Бесплатная музыка из каталога</h2>
        <p className="text-sm text-muted">Только треки, которые можно использовать в рекламе и монтаже. Если лицензия просит указать автора, он сам добавится в подпись поста.</p>
      </div>
      <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); void search(); }}>
        <input className="input min-w-[200px] flex-1" value={q} maxLength={100} onChange={(e) => setQ(e.target.value)} aria-label="Настроение или жанр (по-английски)" placeholder="calm ambient, energetic, cinematic" />
        <button type="submit" className="btn-primary min-h-[44px]" disabled={busy === "search"}>{busy === "search" ? "Ищу…" : "Найти"}</button>
      </form>
      {list && !list.length && <p className="text-sm text-muted">Ничего не нашлось. Попробуйте другое слово: calm, upbeat, piano, cinematic.</p>}
      {list && list.length > 0 && (
        <ul className="divide-y divide-line">
          {list.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center gap-2 py-2">
              <button type="button" className="btn-ghost min-h-[40px] w-[44px]" aria-label={playing === t.id ? "Пауза" : "Слушать"} onClick={() => play(t)}>{playing === t.id ? "❚❚" : "▶"}</button>
              <span className="min-w-0 flex-1 text-sm"><span className="block truncate font-semibold">{t.title}</span>
                <span className="block truncate text-muted">{t.creator || "автор не указан"} · {t.license === "cc0" ? "без указания автора" : "автор в подписи"}{t.durationSec ? ` · ${Math.floor(t.durationSec / 60)}:${String(t.durationSec % 60).padStart(2, "0")}` : ""}</span></span>
              <button type="button" className="btn-ghost min-h-[40px]" disabled={!!busy || added.includes(t.id)} onClick={() => void add(t)}>{added.includes(t.id) ? "Добавлен" : busy === t.id ? "Добавляю…" : "В библиотеку"}</button>
            </li>
          ))}
        </ul>
      )}
      {err && <p role="alert" className="text-sm text-bad-text">{err}</p>}
    </section>
  );
}

/** The library of a business with the catalogue under it: a track added from the catalogue shows up in the list at once. */
export function LibraryWithCatalog({ business, canWrite }: { business: "polar" | "homestory"; canWrite: boolean }) {
  const [k, setK] = useState(0);
  return (
    <>
      <MusicLibrary key={k} business={business} canWrite={canWrite} mode="manage" />
      {canWrite && <MusicCatalog business={business} onAdded={() => setK((x) => x + 1)} />}
    </>
  );
}
