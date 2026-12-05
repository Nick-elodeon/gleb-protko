"use client";
/**
 * «SEO → Календарь»: topic plan of one business: week grid, list by cluster, statuses, one-click «Сделать черновик», keyword ideas.
 * The action bar (build, filters) stays on screen while the list scrolls; every list has an empty and a loading state.
 */
import { useMemo, useState } from "react";
import Link from "next/link";
import clsx from "clsx";
import { send } from "@/components/ads/api";
import { DateInput } from "@/components/ui/date-input";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterChips } from "@/components/ui/filter-chips";
import { useToast } from "@/components/ui/toast";
import {
  PRIORITY_LABEL, TOPIC_INTENT_LABEL, TOPIC_KIND_LABEL, TOPIC_STATUS_LABEL, addDaysYmd, countByStatus, weekStartOf, weeksView,
  type SeoTopic, type TopicLang, type TopicStatus,
} from "@/lib/search/calendar-pure";

type Biz = "polar" | "homestory";
type View = { topics: SeoTopic[]; today: string; updatedAt: string | null };
type Idea = { keyword: string; google: { avgMonthly: number | null; competition: string | null } | null };

const DAY = new Intl.DateTimeFormat("ru-RU", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
const SHORT = new Intl.DateTimeFormat("ru-RU", { timeZone: "UTC", day: "numeric", month: "short" });
const dl = (d: string, f = DAY) => f.format(new Date(`${d}T12:00:00Z`));
const STATUS_TONE: Record<TopicStatus, string> = { idea: "border-line text-muted", in_work: "border-primary/40 text-primary", done: "border-ok/30 text-ok-text" };
const PRIO_TONE: Record<number, string> = { 1: "text-bad-text", 2: "text-warn-text", 3: "text-muted" };
const LANG: Record<TopicLang, string> = { lv: "LV", ru: "RU", en: "EN" };
const vol = (v: number | null) => (v === null ? "спрос не известен" : v <= 10 ? "спрос 0–10" : `${new Intl.NumberFormat("ru-RU").format(v)} в мес.`);

export function SeoCalendar({ business, initial, canWrite, demandReady }: { business: Biz; initial: View; canWrite: boolean; demandReady: boolean }) {
  const toast = useToast();
  const [view, setView] = useState<View>(initial);
  const [mode, setMode] = useState<"week" | "list">("week");
  const [status, setStatus] = useState<"all" | TopicStatus>("all");
  const [anchor, setAnchor] = useState(initial.today);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [edit, setEdit] = useState<string | null>(null);

  const counts = useMemo(() => countByStatus(view.topics), [view.topics]);
  const shown = useMemo(() => view.topics.filter((t) => status === "all" || t.status === status), [view.topics, status]);
  const week = useMemo(() => weeksView(shown, anchor, 1), [shown, anchor]);
  const clusters = useMemo(() => {
    const m = new Map<string, SeoTopic[]>();
    for (const t of shown) m.set(t.cluster, [...(m.get(t.cluster) ?? []), t]);
    return [...m.entries()].sort((a, b) => b[1].length - a[1].length);
  }, [shown]);

  async function build() {
    setBusy("build"); setNote(null);
    const r = await send<{ result: { added: number; ai: string; note: string | null }; view: View }>("/api/seo/search/calendar", { action: "build", business });
    setBusy(null);
    if (!r.ok) return toast.error(r.error);
    setView(r.data.view);
    setNote(r.data.result.note);
    toast.ok(r.data.result.added ? `Добавлено тем: ${r.data.result.added}` : "Новых тем нет");
  }
  async function patch(t: SeoTopic, p: { status?: TopicStatus; date?: string | null }) {
    setBusy(t.id);
    const r = await send<{ topic: SeoTopic }>("/api/seo/search/calendar", { action: "update", business, id: t.id, ...p });
    setBusy(null);
    if (!r.ok) return toast.error(r.error);
    setView((v) => ({ ...v, topics: v.topics.map((x) => (x.id === t.id ? { ...x, ...r.data.topic, ideaId: x.ideaId } : x)) }));
  }
  async function drop(t: SeoTopic) {
    setBusy(t.id);
    const r = await send("/api/seo/search/calendar", { action: "remove", business, id: t.id });
    setBusy(null);
    if (!r.ok) return toast.error(r.error);
    setView((v) => ({ ...v, topics: v.topics.filter((x) => x.id !== t.id) }));
    toast.ok("Тема убрана из плана");
  }
  async function draft(t: SeoTopic) {
    setBusy(t.id);
    const r = await send<{ ideaId: string; created: boolean }>("/api/seo/search/calendar", { action: "draft", business, id: t.id });
    setBusy(null);
    if (!r.ok) return toast.error(r.error);
    setView((v) => ({ ...v, topics: v.topics.map((x) => (x.id === t.id ? { ...x, ideaId: r.data.ideaId, status: x.status === "done" ? "done" : "in_work" } : x)) }));
    toast.show({ text: r.data.created ? "Идея создана: она в плане контента" : "Идея уже создана", action: { label: "К плану", onClick: () => { window.location.href = "/content/plan"; } } });
  }
  async function addIdeas(items: { keyword: string; lang: TopicLang; volume: number | null }[]) {
    const r = await send<{ added: number; view: View }>("/api/seo/search/calendar", { action: "add", business, items });
    if (!r.ok) { toast.error(r.error); return false; }
    setView(r.data.view);
    toast.ok(r.data.added ? `В календарь добавлено: ${r.data.added}` : "Эти запросы уже в календаре");
    return true;
  }

  const Card = ({ t, compact }: { t: SeoTopic; compact?: boolean }) => (
    <li className={clsx("card space-y-1.5 p-2.5 text-sm", t.status === "done" && "opacity-70")}>
      <p className="font-semibold leading-snug">{t.title}</p>
      <p className="text-xs text-muted">«{t.keyword}» · {LANG[t.lang]} · {vol(t.volume)}</p>
      <div className="flex flex-wrap items-center gap-1 text-xs">
        <span className={clsx("chip border", STATUS_TONE[t.status])}>{TOPIC_STATUS_LABEL[t.status]}</span>
        <span className="chip border border-line">{TOPIC_KIND_LABEL[t.kind]}</span>
        {!compact && <span className="chip border border-line">{TOPIC_INTENT_LABEL[t.intent]}</span>}
        <span className={clsx("font-semibold", PRIO_TONE[t.priority])}>{PRIORITY_LABEL[t.priority]}</span>
      </div>
      {!compact && t.reason && <p className="text-xs text-muted">{t.reason}</p>}
      {!compact && <p className="text-xs text-muted">{t.date ? `Дата: ${dl(t.date)}` : "Без даты"}</p>}
      {canWrite && (
        <div className="flex flex-wrap gap-1 pt-0.5">
          {t.ideaId
            ? <Link className="btn-ghost px-2.5 text-xs" href="/content/plan">Идея в плане</Link>
            : <button className="btn-ghost px-2.5 text-xs" disabled={busy === t.id} onClick={() => draft(t)}>Сделать черновик</button>}
          {t.status !== "done" && <button className="btn-quiet text-xs" disabled={busy === t.id} onClick={() => patch(t, { status: t.status === "idea" ? "in_work" : "done" })}>{t.status === "idea" ? "В работу" : "Готово"}</button>}
          {t.status === "done" && <button className="btn-quiet text-xs" disabled={busy === t.id} onClick={() => patch(t, { status: "idea" })}>Вернуть</button>}
          <button className="btn-quiet text-xs" onClick={() => setEdit(edit === t.id ? null : t.id)}>Дата</button>
          <button className="btn-quiet text-xs text-muted" disabled={busy === t.id} onClick={() => drop(t)}>Убрать</button>
        </div>
      )}
      {edit === t.id && canWrite && (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <DateInput aria-label="Дата темы" value={t.date ?? ""} onChange={(e) => { if (/^\d{4}-\d{2}-\d{2}$/.test(e.target.value)) void patch(t, { date: e.target.value }); }} />
          {t.date && <button className="btn-quiet text-xs" onClick={() => patch(t, { date: null })}>Без даты</button>}
        </div>
      )}
    </li>
  );

  const thisWeek = weekStartOf(view.today);
  const start = week.weeks[0].start;
  return (
    <div className="space-y-4">
      <div className="sticky top-0 z-10 -mx-1 flex flex-wrap items-center gap-2 border-b border-line bg-white/95 px-1 py-2 backdrop-blur">
        <FilterChips label="Статус тем" value={status} onChange={(v) => setStatus(v as typeof status)}
          options={[{ value: "all", label: "Все", count: counts.all }, ...(["idea", "in_work", "done"] as const).map((k) => ({ value: k, label: TOPIC_STATUS_LABEL[k], count: counts[k] }))]} />
        <div role="tablist" aria-label="Вид" className="ml-auto flex gap-1">
          {([["week", "Неделя"], ["list", "По группам"]] as const).map(([k, l]) => <button key={k} role="tab" aria-selected={mode === k} onClick={() => setMode(k)} className={clsx("rounded-full border px-3 py-1 text-sm font-semibold", mode === k ? "border-ink bg-ink text-white" : "border-line")}>{l}</button>)}
        </div>
        {canWrite && <button className="btn btn-primary" disabled={busy === "build"} onClick={build}>{busy === "build" ? "Собираем план…" : view.topics.length ? "Добавить темы" : "Собрать план"}</button>}
      </div>
      {note && <p role="status" className="text-sm text-warn-text">{note}</p>}
      <p className="text-xs text-muted">Темы из запросов, спроса и позиций. Ничего не публикуется.</p>

      {view.topics.length === 0 ? (
        <EmptyState type="first" title="План тем пуст" text={demandReady ? "Нажмите «Собрать план»: темы возьмём из ключевых запросов, спроса и позиций." : "Сначала нужны запросы: загрузите ядро в «Реклама → Google → Ключевые слова» или подключите Search Console. Темы можно добавить и из блока «Идеи запросов» ниже."} />
      ) : mode === "week" ? (
        <section aria-label="Неделя" className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <button className="btn-ghost px-3" aria-label="Предыдущая неделя" onClick={() => setAnchor(addDaysYmd(start, -7))}>←</button>
            <p className="min-w-40 text-center font-semibold">{dl(start, SHORT)} – {dl(addDaysYmd(start, 6), SHORT)}</p>
            <button className="btn-ghost px-3" aria-label="Следующая неделя" onClick={() => setAnchor(addDaysYmd(start, 7))}>→</button>
            {start !== thisWeek && <button className="btn-quiet text-sm" onClick={() => setAnchor(view.today)}>Сегодня</button>}
            <span className="ml-auto text-xs text-muted">{week.weeks[0].count ? `Тем на неделе: ${week.weeks[0].count}` : "На этой неделе тем нет"}{week.earlier ? ` · раньше: ${week.earlier}` : ""}{week.later ? ` · позже: ${week.later}` : ""}</span>
          </div>
          <div className="grid gap-3 md:grid-cols-7">
            {week.weeks[0].days.map((d) => (
              <div key={d.date} className={clsx("min-h-24 rounded-lg border p-2", d.date === view.today ? "border-primary" : "border-line")}>
                <p className="mb-1.5 text-xs font-semibold capitalize text-muted">{dl(d.date)}</p>
                {d.topics.length ? <ul className="space-y-2">{d.topics.map((t) => <Card key={t.id} t={t} compact />)}</ul> : <p className="text-xs text-muted">—</p>}
              </div>
            ))}
          </div>
          {week.undated.length > 0 && (
            <div className="space-y-2">
              <h3 className="font-semibold">Без даты · {week.undated.length}</h3>
              <ul className="grid gap-3 md:grid-cols-2">{week.undated.map((t) => <Card key={t.id} t={t} />)}</ul>
            </div>
          )}
        </section>
      ) : shown.length === 0 ? <EmptyState type="filtered" text="С таким статусом тем нет." /> : (
        <section aria-label="Группы" className="space-y-5">
          {clusters.map(([name, list]) => (
            <div key={name} className="space-y-2">
              <h3 className="font-semibold">{name} <span className="num text-xs font-normal text-muted">{list.length}</span></h3>
              <ul className="grid gap-3 md:grid-cols-2">{list.map((t) => <Card key={t.id} t={t} />)}</ul>
            </div>
          ))}
        </section>
      )}

      {canWrite && <KeywordIdeas business={business} onAdd={addIdeas} />}
    </div>
  );
}

/** «Идеи запросов»: Keyword Planner ideas for a few seed words (one call of the daily limit), added to the calendar by tick. */
function KeywordIdeas({ business, onAdd }: { business: Biz; onAdd: (items: { keyword: string; lang: TopicLang; volume: number | null }[]) => Promise<boolean> }) {
  const [seeds, setSeeds] = useState("");
  const [lang, setLang] = useState<TopicLang>("lv");
  const [busy, setBusy] = useState(false);
  const [ideas, setIdeas] = useState<Idea[] | null>(null);
  const [pick, setPick] = useState<Set<string>>(new Set());
  const [msg, setMsg] = useState<string | null>(null);
  async function find(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setMsg(null); setPick(new Set());
    const list = seeds.split(/[,\n]/).map((x) => x.trim()).filter((x) => x.length >= 2).slice(0, 10);
    const r = await send<{ ideas: Idea[]; message: string | null }>("/api/seo/search/demand", { mode: "ideas", business, lang, seeds: list });
    setBusy(false);
    if (!r.ok) return setMsg(r.error);
    setIdeas(r.data.ideas); setMsg(r.data.message);
  }
  const toggle = (k: string) => setPick((p) => { const n = new Set(p); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  async function add() {
    const items = (ideas ?? []).filter((i) => pick.has(i.keyword)).map((i) => ({ keyword: i.keyword, lang, volume: i.google?.avgMonthly ?? null }));
    if (await onAdd(items)) setPick(new Set());
  }
  return (
    <section className="card p-4" aria-label="Идеи запросов">
      <h3 className="mb-2 font-semibold">Идеи запросов</h3>
      <form onSubmit={find} className="flex flex-wrap items-end gap-3">
        <label className="min-w-56 flex-1 text-sm"><span className="mb-1 block text-muted">Слова через запятую (до 10)</span><input className="input w-full" value={seeds} onChange={(e) => setSeeds(e.target.value)} placeholder="aizkari, blackout" /></label>
        <div role="group" aria-label="Язык" className="flex gap-1">{(["lv", "ru", "en"] as const).map((l) => <button key={l} type="button" aria-pressed={lang === l} onClick={() => setLang(l)} className={clsx("rounded-full border px-3 py-1 text-sm font-semibold", lang === l ? "border-ink bg-ink text-white" : "border-line")}>{LANG[l]}</button>)}</div>
        <button className="btn btn-primary" disabled={busy || seeds.trim().length < 2}>{busy ? "Ищем…" : "Найти"}</button>
      </form>
      <p className="mt-2 text-xs text-muted">Спрос в Латвии по данным Google Ads. Один поиск — один запрос из дневного предела.</p>
      {msg && <p role="status" className="mt-2 text-sm text-warn-text">{msg}</p>}
      {ideas && (ideas.length === 0 ? <p className="mt-3 text-sm text-muted">Google не вернул идей по этим словам.</p> : (
        <div className="mt-3 space-y-2">
          <ul className="grid gap-1 sm:grid-cols-2">{ideas.slice(0, 30).map((i) => (
            <li key={i.keyword}><label className="flex cursor-pointer items-center gap-2 rounded border border-line p-2 text-sm"><input type="checkbox" checked={pick.has(i.keyword)} onChange={() => toggle(i.keyword)} /><span className="flex-1">{i.keyword}</span><span className="num text-xs text-muted">{i.google?.avgMonthly == null ? "нет данных" : i.google.avgMonthly <= 10 ? "0–10" : i.google.avgMonthly}</span></label></li>
          ))}</ul>
          <div className="sticky bottom-0 flex items-center gap-3 bg-white/95 py-2"><button className="btn btn-primary" disabled={!pick.size} onClick={add}>В календарь{pick.size ? ` · ${pick.size}` : ""}</button><span className="text-xs text-muted">Темы получат дату по свободным дням.</span></div>
        </div>
      ))}
    </section>
  );
}
