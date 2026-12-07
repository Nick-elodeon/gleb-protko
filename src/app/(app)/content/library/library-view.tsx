"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import clsx from "clsx";
import { api } from "@/lib/api-client";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { ConfirmDialog } from "@/components/ui/confirm";
import { useToast } from "@/components/ui/toast";
import { Icon } from "@/components/ui";
import { SelectionBar } from "@/components/ui/selection-bar";
import { DateSections } from "@/components/ui/date-sections";
import { FORMAT_LABEL } from "@/lib/content/d/pure";

type Item = { id: string; business: string; format: keyof typeof FORMAT_LABEL; status: string; brief: string; caption: string; at: string; tagIds: string[]; favorite: boolean; thumb: string | null; assetCount: number; ideaTitle: string | null; insights: { views: number; reach: number; saves: number; shares: number } | null };
type Tag = { id: string; business: string; name: string; color: string | null; n: number };
type Best = { id: string; business: string; format: keyof typeof FORMAT_LABEL; brief: string; caption: string; score: number | null; reason: string; thumbAssetId: string | null };
type Resp = { items: Item[]; total: number; counts: Record<string, number>; tags: Tag[] };

const STATUS: Record<string, string> = { draft: "Черновик", generating: "Готовится", ready: "Готов", pending_approval: "На согласовании", approved: "Согласован", scheduled: "Запланирован", publishing: "Публикуется", published: "Опубликован", rejected: "Отклонён", failed: "Ошибка" };
const BIZ: Record<string, string> = { polar: "Polar", homestory: "HomeStory" };
const dm = new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Riga", day: "numeric", month: "short" });

/** Название поста везде одно: первая строка подписи, а если её нет — тема (так же в «Очереди»). */
const titleOf = (x: { caption: string; brief: string }) => (x.caption.trim().split("\n")[0] || x.brief.trim() || "Без названия").slice(0, 90);

/** Превью с запасным значком: файл может быть недоступен (удалён, не донесён) — пустая рамка с битой иконкой не нужна. */
function Thumb({ src, format }: { src: string | null; format: keyof typeof FORMAT_LABEL }) {
  const [bad, setBad] = useState(false);
  return src && !bad ? <img src={src} alt="" loading="lazy" onError={() => setBad(true)} className="h-full w-full object-cover" /> : <div className="flex h-full items-center justify-center text-muted"><Icon name={format} className="h-8 w-8" /></div>;
}

export function LibraryView({ businesses, canWrite, scope = "all", initialStatus = "" }: { businesses: string[]; canWrite: boolean; scope?: string; initialStatus?: string }) {
  const toast = useToast();
  const [data, setData] = useState<Resp | null>(null);
  const [best, setBest] = useState<Best[]>([]);
  const [q, setQ] = useState(""), [status, setStatus] = useState(initialStatus), [format, setFormat] = useState(""), [fav, setFav] = useState(false), [tag, setTag] = useState("");
  // Бизнес — из общего переключателя в шапке: своего второго фильтра «Оба бизнеса» здесь нет.
  const biz = scope === "polar" || scope === "homestory" ? scope : "";
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [err, setErr] = useState<string | null>(null);
  const [tagOpen, setTagOpen] = useState(false), [delOpen, setDelOpen] = useState(false), [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const p = new URLSearchParams();
    if (q.trim()) p.set("q", q.trim()); if (status) p.set("status", status); if (format) p.set("format", format); if (biz) p.set("business", biz); if (fav) p.set("favorite", "1"); if (tag) p.set("tag", tag);
    try { setData(await api<Resp>(`/api/content/library?${p}`)); setErr(null); } catch (e) { setErr(e instanceof Error ? e.message : "Не загрузилось"); }
  }, [q, status, format, biz, fav, tag]);
  useEffect(() => { const t = setTimeout(() => void load(), q ? 250 : 0); return () => clearTimeout(t); }, [load, q]);
  useEffect(() => { api<{ best: Best[] }>(`/api/content/library?view=best${biz ? `&business=${biz}` : ""}`).then((r) => setBest(r.best)).catch(() => setBest([])); }, [biz]);

  async function post(body: Record<string, unknown>, ok: string) {
    setBusy(true);
    try { const r = await api<{ changed?: number; skipped?: number; note?: string }>("/api/content/library", { method: "POST", body }); toast.ok(r.note ?? ok); setSel(new Set()); await load(); return true; }
    catch (e) { toast.error(e); return false; } finally { setBusy(false); }
  }
  const ids = [...sel];
  const clearSel = useCallback(() => setSel(new Set()), []);
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const tagName = (id: string) => data?.tags.find((t) => t.id === id)?.name ?? "";

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <input className="input max-w-xs" type="search" placeholder="Поиск по теме и тексту" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Поиск" />
               <select className="input w-auto" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Статус"><option value="">Любой статус</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}{data?.counts[k] ? ` · ${data.counts[k]}` : ""}</option>)}</select>
        <select className="input w-auto" value={format} onChange={(e) => setFormat(e.target.value)} aria-label="Формат"><option value="">Любой формат</option>{Object.entries(FORMAT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <button className={clsx("btn-ghost px-3", fav && "border-primary text-primary")} aria-pressed={fav} onClick={() => setFav((v) => !v)}>★ Избранное</button>
        {canWrite && <button className="btn-quiet" onClick={() => setTagOpen(true)}>Теги</button>}
      </div>
      {data && data.tags.some((t) => t.n > 0) && (
        <div className="flex flex-wrap gap-1.5" aria-label="Теги">
          {data.tags.filter((t) => t.n > 0 || t.id === tag).map((t) => <button key={t.id} onClick={() => setTag(tag === t.id ? "" : t.id)} className={clsx("chip border", tag === t.id ? "border-primary bg-primary/10 text-primary" : "border-line text-muted hover:text-ink")}>{t.name} · {t.n}</button>)}
        </div>
      )}

      {best.length > 0 && !q && !status && !format && !fav && !tag && (
        <section className="space-y-2">
          <h2 className="h2">{best.some((b) => b.score !== null) ? "Лучшие" : "Утверждённые и опубликованные"}</h2>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {best.map((b) => (
              <Link key={b.id} href={`/content/posts/${b.id}`} className="card flex flex-col gap-1 p-3 text-sm hover:border-primary">
                <span className="text-xs text-muted">{BIZ[b.business]} · {FORMAT_LABEL[b.format]}</span>
                <span className="line-clamp-2 font-semibold">{titleOf(b)}</span>
                <span className="text-xs text-muted">{b.reason}</span>
              </Link>
            ))}
          </div>
        </section>
      )}

      {sel.size > 0 && canWrite && (
        <SelectionBar count={sel.size} total={data?.items.length} onAll={() => setSel(new Set(data?.items.map((i) => i.id) ?? []))} onClear={clearSel}>
          <button className="btn-ghost px-3" disabled={busy} onClick={() => post({ action: "favorite", ids, on: true }, "Добавлено в избранное")}>★ В избранное</button>
          <button className="btn-ghost px-3" disabled={busy} onClick={() => post({ action: "favorite", ids, on: false }, "Убрано из избранного")}>Убрать из избранного</button>
          {data?.tags.map((t) => <button key={t.id} className="chip border border-line hover:border-primary" disabled={busy} onClick={() => post({ action: "addTag", ids, tagId: t.id }, `Тег «${t.name}» добавлен`)}>+ {t.name}</button>)}
          <button className="btn-danger px-3" disabled={busy} onClick={() => setDelOpen(true)}>Удалить черновики</button>
        </SelectionBar>
      )}

      {err ? <EmptyState type="error" text={err} action={<button className="btn-primary px-3" onClick={() => load()}>Повторить</button>} />
        : !data ? <EmptyState type="loading" rows={3} />
        : !data.items.length ? <EmptyState type={q || status || format || fav || tag ? "filtered" : "first"} title={q || status || format || fav || tag ? undefined : "Библиотека пуста"} text={q || status || format || fav || tag ? undefined : "Здесь появятся все посты клуба: черновики, готовые и опубликованные."} action={<Link href="/content/studio" className="btn-primary px-3">Новый пост</Link>} />
        : (
          <>
            <DateSections items={[...data.items].sort((x, y) => y.at.localeCompare(x.at))} at={(it) => it.at} keyOf={(it) => it.id} gridClass="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-4"
              dayPicked={canWrite ? (xs) => { const n = xs.filter((x) => sel.has(x.id)).length; return n === 0 ? "none" : n === xs.length ? "all" : "some"; } : undefined}
              onPickDay={canWrite ? (xs, on) => setSel((cur) => { const n = new Set(cur); xs.forEach((x) => (on ? n.add(x.id) : n.delete(x.id))); return n; }) : undefined}
              render={(it) => (
                <div className={clsx("card overflow-hidden", sel.has(it.id) && "border-primary ring-2 ring-primary/20")}>
                  <div className="relative aspect-square bg-stone-2">
                    <Thumb src={it.thumb ? `/api/files/${it.thumb}` : null} format={it.format} />
                    {canWrite && <input type="checkbox" className="absolute left-2 top-2 h-5 w-5" checked={sel.has(it.id)} onChange={() => toggle(it.id)} aria-label={`Выбрать: ${titleOf(it)}`} />}
                    <button className={clsx("absolute right-2 top-2 rounded-full bg-white/90 px-2 py-0.5 text-sm", it.favorite ? "text-warn-text" : "text-muted")} disabled={!canWrite || busy} aria-pressed={it.favorite} aria-label={it.favorite ? "Убрать из избранного" : "В избранное"}
                      onClick={() => post({ action: "favorite", ids: [it.id], on: !it.favorite }, it.favorite ? "Убрано из избранного" : "В избранном")}>{it.favorite ? "★" : "☆"}</button>
                  </div>
                  <Link href={`/content/posts/${it.id}`} className="block space-y-1 p-2.5 text-sm hover:bg-stone-2/50">
                    <span className="flex items-center gap-1.5 text-xs text-muted"><span>{FORMAT_LABEL[it.format]}</span><span>·</span><span>{STATUS[it.status] ?? it.status}</span><span className="ml-auto">{dm.format(new Date(it.at))}</span></span>
                    <span className="line-clamp-2 font-semibold leading-snug">{titleOf(it)}</span>
                    {it.tagIds.length > 0 && <span className="flex flex-wrap gap-1">{it.tagIds.slice(0, 3).map((t) => <span key={t} className="chip bg-stone-2 text-muted">{tagName(t)}</span>)}</span>}
                    {it.insights && <span className="block text-xs text-muted">Охват {it.insights.reach} · сохранений {it.insights.saves}</span>}
                  </Link>
                </div>
              )} />
            <p className="text-xs text-muted">Показано {data.items.length} из {data.total}</p>
          </>
        )}

      {tagOpen && <TagsDialog businesses={businesses} tags={data?.tags ?? []} onClose={() => { setTagOpen(false); void load(); }} />}
      <ConfirmDialog open={delOpen} onClose={() => setDelOpen(false)} danger busy={busy} title={`Удалить выбранное (${sel.size})?`} description="Удалятся только черновики, отклонённые и неудавшиеся. Остальные останутся." confirmLabel="Удалить"
        onConfirm={async () => { await post({ action: "delete", ids }, "Удалено"); setDelOpen(false); }} />
    </div>
  );
}

function TagsDialog({ businesses, tags, onClose }: { businesses: string[]; tags: Tag[]; onClose: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(""), [biz, setBiz] = useState(businesses[0]), [list, setList] = useState(tags);
  async function call(body: Record<string, unknown>) {
    try { return await api<{ tag?: Tag }>("/api/content/library", { method: "POST", body }); } catch (e) { toast.error(e); return null; }
  }
  return (
    <Dialog open onClose={onClose} title="Теги библиотеки" description="Теги нужны, чтобы находить посты: «акция», «отзыв», «зима». Не больше 100 на бизнес.">
      <div className="space-y-3 text-sm">
        <div className="flex gap-2">
          {businesses.length > 1 && <select className="input w-auto" value={biz} onChange={(e) => setBiz(e.target.value)}>{businesses.map((b) => <option key={b} value={b}>{BIZ[b]}</option>)}</select>}
          <input className="input" placeholder="Новый тег" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
          <button className="btn-primary shrink-0 px-3" disabled={!name.trim()} onClick={async () => { const r = await call({ action: "createTag", business: biz, name }); if (r?.tag) { setList((l) => [...l, { ...r.tag!, n: 0 }]); setName(""); } }}>Добавить</button>
        </div>
        <ul className="space-y-1">
          {list.map((t) => <li key={t.id} className="flex items-center justify-between gap-2"><span>{t.name} <span className="text-muted">· {BIZ[t.business]} · {t.n}</span></span>
            <button className="btn-quiet text-bad-text" onClick={async () => { if (await call({ action: "deleteTag", id: t.id })) setList((l) => l.filter((x) => x.id !== t.id)); }}>Удалить</button></li>)}
          {!list.length && <li className="text-muted">Тегов пока нет.</li>}
        </ul>
      </div>
    </Dialog>
  );
}
