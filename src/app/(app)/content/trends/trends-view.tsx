"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import clsx from "clsx";
import { useSearchParams } from "next/navigation";
import { api } from "@/lib/api-client";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { useToast } from "@/components/ui/toast";
import { IdeaBoard } from "@/components/content/ie/idea-board";
import { MontageBoard } from "@/components/content/ie/montage-board";
import { t } from "@/i18n";

type Biz = "polar" | "homestory";
type Card = { id: string; title: string; angle: string | null; kind: string; sourceUrl: string | null; observedAt: string | null };
type Src = { label?: string; state: string; reasonText?: string; items: number; network?: string };
type Settings = { geo: string; keywords: string[]; competitors: string[]; telegramChannels: string[]; youtubeQueries?: string[] };
type RivalPost = { handle: string; permalink: string; caption: string; type: string; at: string; likes: number; comments: number; lift: number };
type Rivals = { connected: boolean; reason: string | null; handles: string[]; statuses: Record<string, string>; posts: RivalPost[] };
const RIVAL_STATUS: Record<string, string> = { not_found: "не публичный профессиональный аккаунт", no_permission: "Meta не даёт читать чужие аккаунты (нужен App Review)", unavailable: "сейчас недоступен" };
type Season = { id: string; date: string; daysLeft: number; name: string; starter: string; prepare: boolean; custom: boolean; cardId?: string };
type Manual = { id: string; title: string; url: string | null; note: string | null; network: string; week: string };
type Video = { id: string; title: string; url: string; network: string; views: number; score: number; why: { code: string; n?: number }[]; author?: string };
type Link = { id: string; title: string; url: string; network: string; channel: string | null };
type Preset = { id: string; label: { ru: string }; hint: { ru: string } };
type Best = { id: string; brief: string; reason: string; format: string };
type Meta = { geos: Record<string, string> };

// lead 09.12: «В вашей нише» first and by default — what fits the brand; «Общие» (the country's tops) second
const TABS = [["niche", "В вашей нише"], ["general", "Общие"], ["season", "Сезон"], ["styles", "Стили"], ["video", "Видео"], ["manual", "Мои тренды"]] as const;
type Tab = (typeof TABS)[number][0];
const BIZ_NAME: Record<string, string> = { polar: "Polar", homestory: "HomeStory" };
const WHY: Record<string, string> = { fast: "быстро набирает просмотры", engaged: "много реакций", short: "короткое", fresh: "свежее", number: "число в заголовке", question: "вопрос в заголовке", niche: "из вашей ниши", tags: "совпали теги", popular: "популярное" };
const nf = new Intl.NumberFormat("ru-RU", { notation: "compact" });
const dm = new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Riga", day: "numeric", month: "short" });
const host = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };

type Ref = { type: "card" | "manual" | "viral" | "occasion"; id: string };

const isTab = (v: string | null): v is Tab => TABS.some(([k]) => k === v);

export function TrendsView({ businesses, canWrite, canLab, scope = "all" }: { businesses: Biz[]; canWrite: boolean; canLab: boolean; scope?: Biz | "all" }) {
  const toast = useToast();
  const sp = useSearchParams();
  // the business follows the header switch; a link may name one (`?biz=`), and only with «Все» in the header there is a select of its own
  const fixed: Biz | null = scope !== "all" && businesses.includes(scope) ? scope : businesses.length === 1 ? businesses[0] : null;
  const fromUrl = sp.get("biz");
  const [biz, setBiz] = useState<Biz>(fixed ?? (businesses.find((b) => b === fromUrl) ?? businesses[0]));
  useEffect(() => { if (fixed) setBiz(fixed); }, [fixed]);
  // the tab lives in the address: a link (`?tab=season` from the calendar) opens it, a reload keeps it
  const [tab, setTabState] = useState<Tab>(() => { const v = sp.get("tab"); return isTab(v) ? v : "niche"; });
  const setTab = useCallback((next: Tab) => {
    setTabState(next);
    try {
      const url = new URL(window.location.href);
      if (next === "niche") url.searchParams.delete("tab"); else url.searchParams.set("tab", next);
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}`);
    } catch { /* only the address bar */ }
  }, []);
  const [loaded, setData] = useState<{ tab: Tab; biz: Biz; data: Record<string, unknown> } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [setOpen, setSetOpen] = useState(false), [linkOpen, setLinkOpen] = useState(false), [manOpen, setManOpen] = useState(false), [occOpen, setOccOpen] = useState(false);

  const load = useCallback(async () => {
    setData(null); setErr(null);
    try { setData({ tab, biz, data: await api<Record<string, unknown>>(`/api/content/trends?business=${biz}&tab=${tab}`) }); } catch (e) { setErr(e instanceof Error ? e.message : "Не загрузилось"); }
  }, [biz, tab]);
  useEffect(() => { void load(); }, [load]);

  async function post(body: Record<string, unknown>, ok?: string) {
    setBusy(String(body.action));
    try { const r = await api<Record<string, unknown>>("/api/content/trends", { method: "POST", body }); if (ok) toast.ok(ok); return r; }
    catch (e) { toast.error(e); return null; } finally { setBusy(null); }
  }
  async function make(ref: Ref, to: "carousel" | "video" | "idea" | "lab", date?: string) {
    const r = await post({ action: "make", ref, business: biz, to, date: date ?? null });
    if (!r) return;
    if (r.postId) toast.show({ text: "Черновик создан", action: { label: "Открыть", onClick: () => { window.location.href = `/content/posts/${r.postId}`; } } });
    else if (r.ideaId) toast.show({ text: "Идея добавлена в план", action: { label: "К плану", onClick: () => { window.location.href = `/content/plan?idea=${encodeURIComponent(String(r.ideaId))}`; } } });
    else toast.ok("Идея передана в «Что попробовать»");
  }

  const Actions = ({ r, date }: { r: Ref; date?: string }) => canWrite ? (
    <div className="flex flex-wrap gap-1 pt-1">
      <button className="btn-ghost px-2.5 text-xs" disabled={!!busy} onClick={() => make(r, "carousel")}>Карусель</button>
      <button className="btn-ghost px-2.5 text-xs" disabled={!!busy} onClick={() => make(r, "video")}>Видео</button>
      <button className="btn-ghost px-2.5 text-xs" disabled={!!busy} onClick={() => make(r, "idea", date)}>В план</button>
      {canLab && <button className="btn-quiet text-xs" disabled={!!busy} onClick={() => make(r, "lab")}>В «Что попробовать»</button>}
    </div>
  ) : null;

  const data = loaded && loaded.tab === tab && loaded.biz === biz ? loaded.data : null;
  const d = data as Record<string, any> | null;
  const sources = d?.sources && !Array.isArray(d.sources) ? (Object.values(d.sources) as Src[]) : ((d?.sources as Src[] | undefined) ?? []);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        {!fixed && businesses.length > 1 && <select className="input w-auto" value={biz} onChange={(e) => setBiz(e.target.value as Biz)} aria-label="Бизнес">{businesses.map((b) => <option key={b} value={b}>{BIZ_NAME[b]}</option>)}</select>}
        <div role="tablist" className="flex gap-1 overflow-x-auto">
          {TABS.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={clsx("whitespace-nowrap rounded-full border px-3 py-1 text-sm font-semibold", tab === k ? "border-primary bg-primary/10 text-primary" : "border-line text-muted hover:text-ink")}>{l}</button>)}
        </div>
        {canWrite && <div className="ml-auto flex gap-2">
          {(tab === "general" || tab === "niche" || tab === "video") && <button className="btn-ghost px-3" onClick={() => setSetOpen(true)}>Настройки</button>}
          {(tab === "general" || tab === "niche") && <button className="btn-ghost px-3" disabled={!!busy} onClick={async () => { const r = await post({ action: "refresh", business: biz }, "Обновлено"); if (r) await load(); }}>{busy === "refresh" ? "Обновляем…" : "Обновить"}</button>}
        </div>}
      </div>

      {err ? <EmptyState type="error" text={err} action={<button className="btn-primary px-3" onClick={load}>Повторить</button>} /> : !d ? <EmptyState type="loading" rows={3} /> : null}

      {d && (tab === "general" || tab === "niche") && (
        <>
          {sources.length > 0 && <div className="flex flex-wrap gap-1.5 text-xs">{sources.map((s, i) => <span key={i} className={clsx("chip border", s.state === "on" ? "border-ok/30 text-ok-text" : s.state === "error" ? "border-bad/30 text-bad-text" : "border-line text-muted")} title={s.reasonText}>{s.label}: {s.state === "on" ? `${s.items}` : s.state === "error" ? "не ответил" : "выключен"}</span>)}</div>}
          {(d.cards as Card[]).length ? (
            <ul className="grid gap-3 md:grid-cols-2">
              {(d.cards as Card[]).map((c) => (
                <li key={c.id} className="card space-y-1 p-3 text-sm">
                  <p className="font-semibold leading-snug">{c.title}</p>
                  {c.angle && <p className="text-muted">{c.angle}</p>}
                  <p className="text-xs text-muted">{c.sourceUrl && c.sourceUrl.startsWith("http") ? <a className="underline" href={c.sourceUrl} target="_blank" rel="noopener noreferrer">{host(c.sourceUrl)}</a> : "источник"}{c.observedAt ? ` · ${dm.format(new Date(c.observedAt))}` : ""}</p>
                  <Actions r={{ type: "card", id: c.id }} />
                  {canWrite && <button className="btn-quiet text-xs text-muted" onClick={async () => { if (await post({ action: "hide", id: c.id })) await load(); }}>Скрыть</button>}
                </li>
              ))}
            </ul>
          ) : <EmptyState type="first" title="Трендов пока нет" text={tab === "niche" ? "Добавьте ключевые слова ниши в «Настройках»: по ним берутся подсказки поиска." : "Источники обновляются раз в сутки. Можно обновить сейчас или добавить свой тренд на вкладке «Мои тренды»."} />}
        </>
      )}

      {d && tab === "season" && (
        <>
          {canWrite && <div className="flex justify-end"><button className="btn-ghost px-3" onClick={() => setOccOpen(true)}>Добавить свою дату</button></div>}
          <ul className="grid gap-3 md:grid-cols-2">
            {(d.items as Season[]).map((o) => (
              <li key={o.id} className="card space-y-1 p-3 text-sm">
                <p className="flex items-baseline justify-between gap-2"><span className="font-semibold">{o.name}</span><span className="num text-xs text-muted">{dm.format(new Date(`${o.date}T12:00:00Z`))} · через {o.daysLeft} дн.</span></p>
                <p className="text-muted">{o.starter}</p>
                {o.prepare && <p className="text-xs text-warn-text">Пора готовиться</p>}
                <Actions r={o.custom && o.cardId ? { type: "card", id: o.cardId } : { type: "occasion", id: o.id }} date={o.date} />
              </li>
            ))}
          </ul>
        </>
      )}

      {d && tab === "styles" && (
        <>
          <ul className="grid gap-3 md:grid-cols-3">
            {(d.presets as Preset[]).map((p) => (
              <li key={p.id} className="card space-y-1 p-3 text-sm"><p className="font-semibold">{p.label.ru}</p><p className="text-muted">{p.hint.ru}</p>
                {canWrite && <Link className="btn-ghost mt-1 inline-flex px-3 text-xs" href={`/content/studio?new=1&preset=${p.id}`}>Создать в этом стиле</Link>}</li>
            ))}
          </ul>
          {(d.best as Best[]).length > 0 && <section className="space-y-2"><h2 className="h2">Ваши лучшие</h2><ul className="grid gap-2 md:grid-cols-3">{(d.best as Best[]).map((b) => <li key={b.id}><Link href={`/content/posts/${b.id}`} className="card block p-3 text-sm hover:border-primary"><span className="line-clamp-2 font-semibold">{b.brief}</span><span className="text-xs text-muted">{b.reason}</span></Link></li>)}</ul></section>}
        </>
      )}

      {d && tab === "video" && (
        <>
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {sources.map((s, i) => <span key={i} className={clsx("chip border", s.state === "on" ? "border-ok/30 text-ok-text" : "border-line text-muted")} title={s.reasonText}>{s.label}: {s.state === "on" ? s.items : "выключен"}</span>)}
            {sources.filter((s) => s.state !== "on" && s.reasonText).map((s, i) => <span key={`r${i}`} className="text-muted">{s.label}: {s.reasonText}</span>)}
            {canWrite && <button className="btn-primary ml-auto px-3" onClick={() => setLinkOpen(true)}>Добавить ролики</button>}
          </div>
          {(d.videos as Video[]).length > 0 && <ul className="grid gap-3 md:grid-cols-2">{(d.videos as Video[]).map((v) => (
            <li key={v.id} className="card space-y-1 p-3 text-sm"><p className="font-semibold leading-snug">{v.title}</p>
              <p className="text-xs text-muted">{v.network} · {nf.format(v.views)} просмотров · {v.why.map((w) => WHY[w.code] ?? w.code).slice(0, 3).join(", ")}</p>
              <p className="text-xs"><a className="underline" href={v.url} target="_blank" rel="noopener noreferrer">{host(v.url)}</a></p>
              <Actions r={{ type: "viral", id: v.id }} />{canWrite && <button className="btn-quiet text-xs" onClick={async () => { if (await post({ action: "removeVideo", id: v.id })) await load(); }}>Убрать</button>}</li>))}</ul>}
          {(d.links as Link[]).length > 0 && <section className="space-y-2"><h2 className="h2">Ваши ссылки</h2><ul className="grid gap-2 md:grid-cols-2">{(d.links as Link[]).map((v) => (
            <li key={v.id} className="card space-y-1 p-3 text-sm"><p className="font-semibold leading-snug">{v.title}</p><p className="text-xs text-muted"><a className="underline" href={v.url} target="_blank" rel="noopener noreferrer">{host(v.url)}</a>{v.channel ? ` · ${v.channel}` : ""}</p>
              <Actions r={{ type: "viral", id: v.id }} />{canWrite && <button className="btn-quiet text-xs" onClick={async () => { if (await post({ action: "removeVideo", id: v.id })) await load(); }}>Убрать</button>}</li>))}</ul></section>}
          {!(d.videos as Video[]).length && !(d.links as Link[]).length && <EmptyState type="first" title="Роликов пока нет" text="Вставьте ссылку на понравившийся ролик: возьмём название и подскажем идею." />}
          <RivalsBlock biz={biz} handles={(d.settings as Settings).competitors} onEdit={() => setSetOpen(true)} canWrite={canWrite} />
        </>
      )}

      {d && tab === "manual" && (
        <>
          {canWrite && <div className="flex justify-end"><button className="btn-primary px-3" onClick={() => setManOpen(true)}>Добавить тренд</button></div>}
          {(d.items as Manual[]).length ? <ul className="grid gap-3 md:grid-cols-2">{(d.items as Manual[]).map((m) => (
            <li key={m.id} className="card space-y-1 p-3 text-sm"><p className="font-semibold">{m.title}</p>{m.note && <p className="text-muted">{m.note}</p>}
              <p className="text-xs text-muted">{m.network}{m.url ? <> · <a className="underline" href={m.url} target="_blank" rel="noopener noreferrer">{host(m.url)}</a></> : null}</p>
              <Actions r={{ type: "manual", id: m.id }} />{canWrite && <button className="btn-quiet text-xs text-bad-text" onClick={async () => { if (await post({ action: "removeManual", id: m.id })) await load(); }}>Удалить</button>}</li>))}</ul>
            : <EmptyState type="first" title="Своих трендов пока нет" text="Увидели тренд в TikTok или Instagram? Запишите одной строкой." />}
        </>
      )}

      {/* round 8 self-review 14.12: «Аналитика» (leaders of ideas, the montage review) moved here from «План», where it read as one more list of ideas */}
      <details className="card p-3" data-testid="trends-analytics">
        <summary className="cursor-pointer text-sm font-semibold">{t("content.planBoard.analytics")} <span className="font-normal text-muted">· {t("content.proposals.analyticsHint")}</span></summary>
        <div className="mt-3 space-y-5"><IdeaBoard business={biz} /><MontageBoard business={biz} /></div>
      </details>

      {setOpen && d && <SettingsDialog biz={biz} init={d.settings as Settings} geos={(d.meta?.geos ?? { LV: "Латвия" }) as Record<string, string>} onClose={() => setSetOpen(false)} onSaved={() => { setSetOpen(false); void load(); }} />}
      {linkOpen && <TextDialog title="Ссылки на ролики" hint="По одной на строке: YouTube, TikTok или Telegram." label="Ссылки" rows={6} onClose={() => setLinkOpen(false)}
        onSave={async (v) => { const r = await post({ action: "addLinks", business: biz, text: v }); if (r) { toast.ok(`Добавлено: ${r.added}${(r.skipped as string[]).length ? `, пропущено: ${(r.skipped as string[]).length}` : ""}`); setLinkOpen(false); await load(); } }} />}
      {manOpen && <ManualDialog onClose={() => setManOpen(false)} onSave={async (b) => { const r = await post({ action: "addManual", business: biz, ...b }, "Тренд сохранён"); if (r) { setManOpen(false); await load(); } }} />}
      {occOpen && <OccasionDialog onClose={() => setOccOpen(false)} onSave={async (b) => { const r = await post({ action: "addOccasion", business: biz, ...b }, "Дата добавлена"); if (r) { setOccOpen(false); await load(); } }} />}
    </div>
  );
}

function Foot({ onClose, onOk, ok = "Сохранить", disabled }: { onClose: () => void; onOk: () => void; ok?: string; disabled?: boolean }) {
  return <><button className="btn-quiet min-h-[44px]" onClick={onClose}>Отмена</button><button className="btn-primary min-h-[44px]" disabled={disabled} onClick={onOk}>{ok}</button></>;
}

function TextDialog({ title, hint, label, rows, onClose, onSave }: { title: string; hint: string; label: string; rows: number; onClose: () => void; onSave: (v: string) => Promise<void> }) {
  const [v, setV] = useState(""), [busy, setBusy] = useState(false);
  return <Dialog open onClose={onClose} title={title} description={hint} footer={<Foot onClose={onClose} ok={busy ? "Читаем…" : "Добавить"} disabled={busy || !v.trim()} onOk={async () => { setBusy(true); await onSave(v); setBusy(false); }} />}>
    <textarea className="input" rows={rows} value={v} aria-label={label} onChange={(e) => setV(e.target.value)} placeholder="https://" /></Dialog>;
}

function ManualDialog({ onClose, onSave }: { onClose: () => void; onSave: (b: Record<string, string>) => Promise<void> }) {
  const [title, setTitle] = useState(""), [url, setUrl] = useState(""), [note, setNote] = useState(""), [network, setNetwork] = useState("tiktok");
  return <Dialog open onClose={onClose} title="Свой тренд" footer={<Foot onClose={onClose} disabled={!title.trim()} onOk={() => onSave({ title, url, note, network })} />}>
    <div className="space-y-3 text-sm">
      <label className="block"><span className="mb-1 block font-semibold">Что за тренд</span><input className="input" maxLength={160} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
      <div className="grid grid-cols-2 gap-3">
        <label className="block"><span className="mb-1 block font-semibold">Где увидели</span><select className="input" value={network} onChange={(e) => setNetwork(e.target.value)}>{["tiktok", "instagram", "youtube", "reddit", "other"].map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
        <label className="block"><span className="mb-1 block font-semibold">Ссылка</span><input className="input" type="url" placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} /></label>
      </div>
      <label className="block"><span className="mb-1 block font-semibold">Как это можно повторить у нас</span><textarea className="input" rows={3} maxLength={400} value={note} onChange={(e) => setNote(e.target.value)} /></label>
    </div></Dialog>;
}

function OccasionDialog({ onClose, onSave }: { onClose: () => void; onSave: (b: Record<string, string>) => Promise<void> }) {
  const [title, setTitle] = useState(""), [date, setDate] = useState(""), [note, setNote] = useState("");
  return <Dialog open onClose={onClose} title="Своя дата" description="Годовщина клуба, местное событие, открытие сезона: попадёт в сезонный список и в план." footer={<Foot onClose={onClose} disabled={!title.trim() || !date} onOk={() => onSave({ title, date, note })} />}>
    <div className="space-y-3 text-sm">
      <label className="block"><span className="mb-1 block font-semibold">Название</span><input className="input" maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
      <label className="block"><span className="mb-1 block font-semibold">Дата</span><input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
      <label className="block"><span className="mb-1 block font-semibold">Заметка</span><input className="input" maxLength={280} value={note} onChange={(e) => setNote(e.target.value)} /></label>
    </div></Dialog>;
}

function SettingsDialog({ biz, init, geos, onClose, onSaved }: { biz: Biz; init: Settings; geos: Record<string, string>; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [geo, setGeo] = useState(init.geo || "LV"), [kw, setKw] = useState(init.keywords.join(", ")), [tg, setTg] = useState(init.telegramChannels.join("\n")), [busy, setBusy] = useState(false);
  const [rivals, setRivals] = useState((init.competitors ?? []).join(", ")), [yt, setYt] = useState((init.youtubeQueries ?? []).join(", ")), [sug, setSug] = useState<{ word: string; items: string[] }[] | null>(null), [sugBusy, setSugBusy] = useState(false);
  const list = (v: string) => v.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
  async function suggest() {
    setSugBusy(true);
    try { const r = await api<{ groups: { word: string; items: string[] }[] }>("/api/content/trends", { method: "POST", body: { action: "suggest", business: biz, words: list(kw).slice(0, 6) } }); setSug(r.groups); } catch (e) { toast.error(e); } finally { setSugBusy(false); }
  }
  async function save() {
    setBusy(true);
    try {
      await api("/api/content/trends", { method: "POST", body: { action: "settings", business: biz, geo, keywords: list(kw), competitors: list(rivals), youtubeQueries: list(yt), telegramChannels: tg.split(/\s+/).filter(Boolean) } });
      toast.ok("Сохранено"); onSaved();
    } catch (e) { toast.error(e); setBusy(false); }
  }
  return <Dialog open onClose={onClose} title="Настройки трендов" footer={<Foot onClose={onClose} disabled={busy} onOk={save} />}>
    <div className="space-y-3 text-sm">
      <label className="block"><span className="mb-1 block font-semibold">Страна</span><select className="input" value={geo} onChange={(e) => setGeo(e.target.value)}>{Object.entries(geos).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      <label className="block"><span className="mb-1 block font-semibold">Слова ниши через запятую</span><input className="input" value={kw} onChange={(e) => setKw(e.target.value)} placeholder="ледяная купель, закаливание" /></label>
      <div className="space-y-1">
        <button type="button" className="btn-ghost px-3 text-xs" disabled={sugBusy || !list(kw).length} onClick={suggest}>{sugBusy ? "Ищем…" : "Что ищут по этим словам"}</button>
        {sug && (sug.length ? <ul className="space-y-1">{sug.map((g) => <li key={g.word} className="flex flex-wrap items-center gap-1 text-xs"><span className="text-muted">{g.word}:</span>{g.items.map((it) => <button key={it} type="button" className="chip border border-line" onClick={() => setKw((v) => (list(v).some((x) => x.toLowerCase() === it.toLowerCase()) ? v : [...list(v), it].join(", ")))}>{it}</button>)}</li>)}</ul> : <p className="text-xs text-muted">Подсказок нет: попробуйте другие слова позже.</p>)}
      </div>
      <label className="block"><span className="mb-1 block font-semibold">Запросы для поиска роликов на YouTube</span><input className="input" value={yt} onChange={(e) => setYt(e.target.value)} placeholder="если пусто, берём слова ниши" /><span className="mt-1 block text-xs text-muted">До 6 запросов, один общий поиск коротких роликов за 30 дней.</span></label>
      <label className="block"><span className="mb-1 block font-semibold">Instagram конкурентов</span><input className="input" value={rivals} onChange={(e) => setRivals(e.target.value)} placeholder="@competitor1, @competitor2" /><span className="mt-1 block text-xs text-muted">До 10 открытых бизнес-аккаунтов. Лучшие посты показываем во вкладке «Видео».</span></label>
      <label className="block"><span className="mb-1 block font-semibold">Каналы Telegram для наблюдения</span><textarea className="input" rows={3} value={tg} onChange={(e) => setTg(e.target.value)} placeholder="@channel" /><span className="mt-1 block text-xs text-muted">Читаем только открытые каналы и только если сайт разрешает роботам.</span></label>
    </div></Dialog>;
}

/** Competitors' best recent Instagram posts (read-only, business_discovery with this business's own account). Loaded on click, never stored. */
function RivalsBlock({ biz, handles, canWrite, onEdit }: { biz: Biz; handles: string[]; canWrite: boolean; onEdit: () => void }) {
  const toast = useToast();
  const [data, setData] = useState<Rivals | null>(null), [busy, setBusy] = useState(false);
  async function load() {
    setBusy(true);
    try { setData(await api<Rivals>("/api/content/trends", { method: "POST", body: { action: "rivals", business: biz } })); } catch (e) { toast.error(e); } finally { setBusy(false); }
  }
  return (
    <section className="space-y-2" aria-label="Конкуренты в Instagram">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="h2">Конкуренты в Instagram</h2>
        {handles.length > 0 && <button className="btn-ghost px-3 text-xs" disabled={busy} onClick={load}>{busy ? "Читаем…" : data ? "Обновить" : "Показать лучшие посты"}</button>}
        {canWrite && <button className="btn-quiet text-xs" onClick={onEdit}>{handles.length ? "Изменить список" : "Указать аккаунты"}</button>}
      </div>
      {!handles.length && <p className="text-xs text-muted">Укажите аккаунты конкурентов в «Настройках»: покажем их сильные посты.</p>}
      {data && !data.connected && <p className="text-sm text-warn-text">{data.reason ?? "Instagram не подключён."} Пока можно добавить интересные посты ссылкой.</p>}
      {data?.connected && data.posts.length === 0 && <p className="text-sm text-muted">Заметно сильных постов за 30 дней нет{Object.entries(data.statuses).filter(([, v]) => v !== "ok").length ? `. Не прочитали: ${Object.entries(data.statuses).filter(([, v]) => v !== "ok").map(([h, v]) => `@${h} (${RIVAL_STATUS[v] ?? v})`).join(", ")}` : ""}.</p>}
      {data && data.posts.length > 0 && <ul className="grid gap-3 md:grid-cols-2">{data.posts.map((p) => (
        <li key={p.permalink} className="card space-y-1 p-3 text-sm"><p className="font-semibold leading-snug">{p.caption || `@${p.handle}`}</p>
          <p className="text-xs text-muted">@{p.handle} · {p.type.toLowerCase()} · {p.likes} лайков, {p.comments} комментариев · в {p.lift} раза выше обычного</p>
          <p className="text-xs"><a className="underline" href={p.permalink} target="_blank" rel="noopener noreferrer">{host(p.permalink)}</a></p></li>
      ))}</ul>}
      <p className="text-xs text-muted">Чужие подписи только показываем: они не сохраняются и не отправляются в ИИ.</p>
    </section>
  );
}
