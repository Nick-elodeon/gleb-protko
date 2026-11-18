"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api, errorMessage } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";

type Biz = "polar" | "homestory";
type Lang = "lv" | "ru" | "en";
const URL_ = "/api/ads/google/keywords";

function useAction() {
  const router = useRouter(); const toast = useToast(); const [busy, setBusy] = useState(false);
  async function run<T = unknown>(body: unknown, ok?: (r: T) => string): Promise<T | null> {
    if (busy) return null; setBusy(true);
    try { const r = await api<T>(URL_, { method: "POST", body }); if (ok) toast.ok(ok(r)); router.refresh(); return r; } catch (e) { toast.error(errorMessage(e)); return null; } finally { setBusy(false); }
  }
  return { run, busy };
}

export function LoadCoreButton({ business }: { business: Biz }) {
  const { run, busy } = useAction();
  return <button type="button" className="btn-primary" disabled={busy} onClick={() => run<{ keywords: number; items: number }>({ action: "load_core", business }, (r) => `Загружено ключей: ${r.keywords}, минус-слов: ${r.items}`)}>Загрузить стартовое ядро из ресерча</button>;
}

export function PlannerButton() {
  const { run, busy } = useAction();
  return <button type="button" className="btn-ghost" disabled={busy} onClick={() => run({ action: "planner_run" }, () => "Обновление объёмов поставлено в очередь")}>Обновить объёмы</button>;
}

export function AddIdeaForm({ business, defaultLang = "lv" }: { business: Biz; defaultLang?: Lang }) {
  const { run, busy } = useAction();
  const [text, setText] = useState(""); const [lang, setLang] = useState<Lang>(defaultLang);
  return (
    <form className="flex flex-wrap items-center gap-2" onSubmit={async (e) => { e.preventDefault(); const r = await run({ action: "add", business, items: [{ lang, text }], source: "manual" }, () => "Идея добавлена"); if (r) setText(""); }}>
      <label className="sr-only" htmlFor={`idea-${business}`}>Новая идея</label>
      <input id={`idea-${business}`} className="input min-w-0 flex-1 basis-48" value={text} onChange={(e) => setText(e.target.value)} maxLength={120} minLength={2} required placeholder="Новая идея: слово или фраза" />
      <label className="sr-only" htmlFor={`idea-lang-${business}`}>Язык</label>
      <select id={`idea-lang-${business}`} className="input w-24" value={lang} onChange={(e) => setLang(e.target.value as Lang)}><option value="lv">LV</option><option value="ru">RU</option><option value="en">EN</option></select>
      <button className="btn-ghost" type="submit" disabled={busy}>Добавить</button>
    </form>
  );
}

type Idea = { text: string; normalized: string; avg: number | null; low: number | null; high: number | null; competition: string | null; known: boolean };
export function IdeasPanel({ business, enabled }: { business: Biz; enabled: boolean }) {
  const toast = useToast(); const router = useRouter();
  const [seeds, setSeeds] = useState(""); const [lang, setLang] = useState<Lang>("lv"); const [url, setUrl] = useState(""); const [ideas, setIdeas] = useState<Idea[] | null>(null); const [busy, setBusy] = useState(false);
  if (!enabled) return <p className="text-sm text-muted">Keyword Planner недоступен до подключения Google Ads.</p>;
  async function find(e: React.FormEvent) {
    e.preventDefault(); if (busy) return; setBusy(true);
    try { const r = await api<{ ideas: Idea[] }>(URL_, { method: "POST", body: { action: "ideas", business, lang, seeds: seeds.split(",").map((x) => x.trim()).filter(Boolean), url: url.trim() || undefined } }); setIdeas(r.ideas); } catch (er) { toast.error(errorMessage(er)); } finally { setBusy(false); }
  }
  async function add(i: Idea) {
    try { await api(URL_, { method: "POST", body: { action: "add", business, items: [{ lang, text: i.text, cluster: "Идеи Planner", intent: "warm" }], source: "planner" } }); setIdeas((x) => x?.map((y) => (y.normalized === i.normalized ? { ...y, known: true } : y)) ?? null); router.refresh(); } catch (er) { toast.error(errorMessage(er)); }
  }
  return (
    <div className="space-y-2">
      <form className="flex flex-wrap items-center gap-2" onSubmit={find}>
        <label className="sr-only" htmlFor={`seeds-${business}`}>Слова через запятую</label>
        <input id={`seeds-${business}`} className="input min-w-0 flex-1 basis-48" value={seeds} onChange={(e) => setSeeds(e.target.value)} placeholder="Слова через запятую (до 10)" maxLength={400} />
        <label className="sr-only" htmlFor={`url-${business}`}>Адрес сайта</label>
        <input id={`url-${business}`} className="input min-w-0 flex-1 basis-48" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Адрес сайта (необязательно)" maxLength={300} inputMode="url" />
        <select aria-label="Язык" className="input w-24" value={lang} onChange={(e) => setLang(e.target.value as Lang)}><option value="lv">LV</option><option value="ru">RU</option><option value="en">EN</option></select>
        <button className="btn-ghost" type="submit" disabled={busy}>Найти идеи</button>
      </form>
      {ideas && (ideas.length === 0 ? <p className="text-sm text-muted">Идей не нашлось: объёмы по нишевым запросам в Латвии часто пустые.</p> : (
        <ul className="divide-y divide-line rounded-xl border border-line">
          {ideas.map((i) => (
            <li key={i.normalized} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 basis-32 break-words font-semibold">{i.text}</span>
              <span className="num text-xs text-muted">{i.low != null && i.high != null ? `${i.low}–${i.high} в мес.` : i.avg != null ? `~${i.avg} в мес.` : "нет данных"}{i.competition ? ` · ${i.competition.toLowerCase()}` : ""}</span>
              {i.known ? <span className="chip border border-line text-xs">уже в списке</span> : <button type="button" className="btn-ghost" onClick={() => add(i)}>Добавить идею</button>}
            </li>
          ))}
        </ul>
      ))}
    </div>
  );
}

export function TermIdeaButton({ business, term, lang }: { business: Biz; term: string; lang: Lang }) {
  const { run, busy } = useAction();
  return <button type="button" className="btn-ghost" disabled={busy} onClick={() => run({ action: "add", business, items: [{ lang, text: term, cluster: "Из запросов", intent: "hot" }], source: "search_term" }, () => "Добавлено как идея")}>Добавить как ключ-идею</button>;
}

const STATUS_BTN: [string, string][] = [["active", "В работу"], ["paused", "Пауза"], ["rejected", "Отклонить"], ["idea", "Вернуть в идеи"]];
export function KeywordStatus({ id, status }: { id: string; status: string }) {
  const { run, busy } = useAction();
  return (
    <div className="flex flex-wrap gap-1" role="group" aria-label="Статус ключа">
      {STATUS_BTN.filter(([v]) => v !== status).map(([v, l]) => <button key={v} type="button" disabled={busy} onClick={() => run({ action: "status", id, status: v })} className="min-h-[36px] rounded-lg bg-stone-2 px-2 text-xs font-semibold text-ink-2 hover:bg-stone-3">{l}</button>)}
    </div>
  );
}

export function ListStatus({ id, status }: { id: string; status: string }) {
  const { run, busy } = useAction();
  return (
    <div className="flex flex-wrap gap-1" role="group" aria-label="Статус списка">
      {([["in_account", "Отметить: добавлен в аккаунт"], ["rejected", "Отклонить"], ["proposed", "Вернуть в предложенные"]] as const).filter(([v]) => v !== status).map(([v, l]) => <button key={v} type="button" disabled={busy} onClick={() => run({ action: "neg_list", id, status: v })} className="min-h-[36px] rounded-lg bg-stone-2 px-2 text-xs font-semibold text-ink-2 hover:bg-stone-3">{l}</button>)}
    </div>
  );
}

export function LandingForm({ business, lang }: { business: Biz; lang: Lang }) {
  const { run, busy } = useAction();
  const [url, setUrl] = useState("");
  return (
    <form className="flex flex-wrap items-center gap-2" onSubmit={async (e) => { e.preventDefault(); const r = await run({ action: "landing_add", business, lang, url }, () => "Страница добавлена"); if (r) setUrl(""); }}>
      <label className="sr-only" htmlFor={`lp-${business}-${lang}`}>Адрес страницы на этом языке</label>
      <input id={`lp-${business}-${lang}`} className="input min-w-0 flex-1 basis-48" inputMode="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://… страница на этом языке" maxLength={300} required />
      <button className="btn-ghost" type="submit" disabled={busy}>Добавить</button>
    </form>
  );
}
