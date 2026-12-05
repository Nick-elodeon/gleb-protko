"use client";
/** Client pieces of «SEO → по запросам и топам»: sub-tabs, refresh buttons, ideas form, Google connection (owner). */
import { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import clsx from "clsx";
import { send } from "@/components/ads/api";
import { useStepUp } from "@/components/security/step-up";

type Biz = "polar" | "homestory";

const TABS = [
  { href: "/content/seo", label: "Аудит сайта", exact: true },
  { href: "/content/seo/positions", label: "Позиции" },
  { href: "/content/seo/demand", label: "Спрос" },
  { href: "/content/seo/calendar", label: "Календарь" },
  { href: "/content/seo/rivals", label: "Конкуренты в поиске" },
  { href: "/content/seo/setup", label: "Подключение Google" },
];

export function SeoSubTabs({ search }: { search: boolean }) {
  const path = usePathname();
  if (!search) return null;
  return (
    <nav className="mb-4 flex flex-wrap gap-1" aria-label="Разделы SEO">
      {TABS.map((t) => {
        const on = t.exact ? path === t.href : path.startsWith(t.href);
        return <Link key={t.href} href={t.href} aria-current={on ? "page" : undefined} className={clsx("rounded-full px-3 py-1.5 text-sm font-semibold", on ? "bg-primary text-white" : "border border-line bg-surface text-muted hover:text-ink")}>{t.label}</Link>;
      })}
    </nav>
  );
}

function Msg({ m }: { m: { ok: boolean; text: string } | null }) {
  if (!m) return null;
  return <p role={m.ok ? "status" : "alert"} className={clsx("text-sm", m.ok ? "text-ok-text" : "text-bad-text")}>{m.text}</p>;
}

export function SyncButton({ business }: { business: Biz }) {
  const [busy, setBusy] = useState(false);
  const [m, setM] = useState<{ ok: boolean; text: string } | null>(null);
  async function go() {
    setBusy(true);
    const r = await send<{ queued: number }>("/api/seo/search/sync", { business });
    setBusy(false);
    setM(r.ok ? { ok: true, text: "Обновление запущено. Обновите страницу через пару минут." } : { ok: false, text: r.error });
  }
  return <div className="flex flex-wrap items-center gap-2"><button className="btn" onClick={go} disabled={busy}>{busy ? "Запускаем…" : "Обновить данные"}</button><Msg m={m} /></div>;
}

export function DemandRefresh({ business }: { business: Biz }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [m, setM] = useState<{ ok: boolean; text: string } | null>(null);
  async function go() {
    setBusy(true);
    const r = await send<{ known: number; total: number; stopped: string | null; message: string | null }>("/api/seo/search/demand", { mode: "refresh", business });
    setBusy(false);
    if (!r.ok) return setM({ ok: false, text: r.error });
    setM({ ok: !r.data.stopped, text: r.data.message ?? `Цифры есть для ${r.data.known} из ${r.data.total} запросов.` });
    router.refresh();
  }
  return <div className="flex flex-wrap items-center gap-2"><button className="btn btn-primary" onClick={go} disabled={busy}>{busy ? "Загружаем…" : "Обновить спрос"}</button><Msg m={m} /></div>;
}

type Idea = { keyword: string; google: { avgMonthly: number | null; competition: string | null; lowBidMicros: number | null; highBidMicros: number | null } | null; bing: { impressions: number } | null };

export function IdeasForm({ business, canAdd, money }: { business: Biz; canAdd: boolean; money: boolean }) {
  const [seeds, setSeeds] = useState("");
  const [lang, setLang] = useState<"lv" | "ru" | "en">("lv");
  const [busy, setBusy] = useState(false);
  const [ideas, setIdeas] = useState<Idea[] | null>(null);
  const [pick, setPick] = useState<Set<string>>(new Set());
  const [m, setM] = useState<{ ok: boolean; text: string } | null>(null);
  async function find(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setM(null); setPick(new Set());
    const list = seeds.split(/[,\n]/).map((x) => x.trim()).filter((x) => x.length >= 2).slice(0, 10);
    const r = await send<{ ideas: Idea[]; message: string | null }>("/api/seo/search/demand", { mode: "ideas", business, lang, seeds: list });
    setBusy(false);
    if (!r.ok) return setM({ ok: false, text: r.error });
    setIdeas(r.data.ideas);
    if (r.data.message) setM({ ok: false, text: r.data.message });
  }
  async function add() {
    const r = await send<{ added: number }>("/api/seo/search/demand", { mode: "add", business, lang, keywords: [...pick] });
    setM(r.ok ? { ok: true, text: r.data.added ? `Добавлено в ядро: ${r.data.added}.` : "Эти слова уже есть в ядре." } : { ok: false, text: r.error });
    if (r.ok) setPick(new Set());
  }
  const toggle = (k: string) => setPick((p) => { const n = new Set(p); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  return (
    <section className="card mb-6 p-4" aria-label="Подобрать запросы">
      <h3 className="mb-2 font-semibold">Подобрать запросы</h3>
      <form onSubmit={find} className="grid gap-3 sm:grid-cols-[1fr_auto_auto] sm:items-end">
        <label className="text-sm"><span className="mb-1 block text-muted">Слова через запятую (до 10)</span><input className="input w-full" value={seeds} onChange={(e) => setSeeds(e.target.value)} placeholder="aizkari, žalūzijas" required /></label>
        <label className="text-sm"><span className="mb-1 block text-muted">Язык</span><select className="input" value={lang} onChange={(e) => setLang(e.target.value as "lv" | "ru" | "en")}><option value="lv">Латышский</option><option value="ru">Русский</option><option value="en">Английский</option></select></label>
        <button className="btn btn-primary" disabled={busy}>{busy ? "Ищем…" : "Найти"}</button>
      </form>
      <p className="mt-2 text-xs text-muted">Спрос в Латвии по данным Google Ads. Один поиск расходует один запрос из дневного предела.</p>
      <Msg m={m} />
      {ideas && (ideas.length === 0 ? <p className="mt-3 text-sm text-muted">Google не вернул идей по этим словам.</p> : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-muted">{canAdd && <th className="p-2" />}<th className="p-2">Запрос</th><th className="p-2 text-right">В месяц</th><th className="p-2">Конкуренция в рекламе</th>{money && <th className="p-2 text-right">Ставка за клик</th>}<th className="p-2 text-right">Bing, показы</th></tr></thead>
            <tbody className="divide-y divide-line">{ideas.map((i) => (
              <tr key={i.keyword}>
                {canAdd && <td className="p-2"><input type="checkbox" aria-label={`Выбрать «${i.keyword}»`} checked={pick.has(i.keyword)} onChange={() => toggle(i.keyword)} /></td>}
                <td className="p-2">{i.keyword}</td>
                <td className="num p-2 text-right">{i.google?.avgMonthly == null ? "нет данных" : i.google.avgMonthly <= 10 ? "0–10" : i.google.avgMonthly}</td>
                <td className="p-2">{COMP[i.google?.competition ?? ""] ?? "—"}</td>
                {money && <td className="num p-2 text-right">{i.google?.lowBidMicros != null && i.google?.highBidMicros != null ? `${(i.google.lowBidMicros / 1e6).toFixed(2)}–${(i.google.highBidMicros / 1e6).toFixed(2)} €` : "—"}</td>}
                <td className="num p-2 text-right">{i.bing?.impressions ?? "—"}</td>
              </tr>))}</tbody>
          </table>
          {canAdd && <button className="btn mt-3" disabled={!pick.size} onClick={add}>Добавить в ядро ({pick.size})</button>}
        </div>
      ))}
    </section>
  );
}
export const COMP: Record<string, string> = { LOW: "низкая", MEDIUM: "средняя", HIGH: "высокая" };

type Site = { siteUrl: string; permissionLevel: string; suggested: boolean; takenBy: Biz | null };
export function ConnectSites({ business, label }: { business: Biz; label: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [sites, setSites] = useState<Site[] | null>(null);
  const [m, setM] = useState<{ ok: boolean; text: string } | null>(null);
  async function discover() {
    setBusy(true); setM(null);
    const r = await send<{ sites: Site[]; error: string | null }>("/api/seo/search/sites", { action: "discover", business });
    setBusy(false);
    if (!r.ok) return setM({ ok: false, text: r.error });
    setSites(r.data.sites);
    if (r.data.error) setM({ ok: false, text: ERR[r.data.error] ?? "Search Console не ответил." });
  }
  async function connect(property: string) {
    setBusy(true);
    const r = await send("/api/seo/search/sites", { action: "connect", business, property });
    setBusy(false);
    setM(r.ok ? { ok: true, text: "Сайт подключён. Первые данные появятся в течение часа." } : { ok: false, text: r.error });
    if (r.ok) router.refresh();
  }
  return (
    <div className="mt-2">
      <button className="btn" onClick={discover} disabled={busy}>{busy ? "Смотрим…" : `Найти сайты для ${label}`}</button>
      <Msg m={m} />
      {sites && (sites.length === 0 ? <p className="mt-2 text-sm text-muted">Сервисный аккаунт пока не видит ни одного сайта.</p> : (
        <ul className="mt-2 divide-y divide-line rounded border border-line">{sites.map((s) => (
          <li key={s.siteUrl} className="flex flex-wrap items-center gap-2 p-2 text-sm">
            <span className="min-w-0 flex-1 break-all">{s.siteUrl}</span>
            {s.suggested && <span className="text-xs text-ok-text">подходит к сайту бренда</span>}
            {s.takenBy && s.takenBy !== business ? <span className="text-xs text-muted">уже у другого бренда</span> : s.takenBy === business ? <span className="text-xs text-muted">подключён</span> : <button className="btn btn-sm" onClick={() => connect(s.siteUrl)} disabled={busy}>Подключить</button>}
          </li>))}</ul>
      ))}
    </div>
  );
}
const ERR: Record<string, string> = {
  NOT_CONFIGURED: "Файл ключа сервисного аккаунта на сервере не указан.",
  KEY_INVALID: "Файл ключа не читается или не подходит.",
  AUTH_FAILED: "Google не принял ключ: создайте новый.",
  API_DISABLED: "В Google Cloud не включён Search Console API.",
  QUOTA: "Google просит подождать. Повторите позже.",
  UNAVAILABLE: "Search Console не ответил. Повторите позже.",
};

export function CheckAccess() {
  const [busy, setBusy] = useState(false);
  const [r, setR] = useState<{ searchConsole: { ok: boolean; message: string }; planner: { ok: boolean; message: string } } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  async function go() {
    setBusy(true); setErr(null);
    const x = await send<NonNullable<typeof r>>("/api/seo/search/check", {});
    setBusy(false);
    if (!x.ok) return setErr(x.error);
    setR(x.data);
  }
  return (
    <div className="flex flex-col gap-2">
      <button className="btn btn-primary self-start" onClick={go} disabled={busy}>{busy ? "Проверяем…" : "Проверить доступ"}</button>
      {err && <p role="alert" className="text-sm text-bad-text">{err}</p>}
      {r && <ul className="text-sm">
        <li className={r.searchConsole.ok ? "text-ok-text" : "text-bad-text"}>Search Console: {r.searchConsole.message}</li>
        <li className={r.planner.ok ? "text-ok-text" : "text-bad-text"}>Планировщик ключевых слов: {r.planner.message}</li>
      </ul>}
    </div>
  );
}

export function CopyText({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return <button className="btn btn-sm" onClick={async () => { try { await navigator.clipboard.writeText(text); setDone(true); } catch { setDone(false); } }}>{done ? "Скопировано" : "Скопировать"}</button>;
}

/**
 * The owner picks the downloaded JSON key on his computer; it is read in the browser and sent once (step-up first). The page never shows it
 * again: only the public address of the service account.
 */
export function UploadSaKey({ email }: { email: string | null }) {
  const router = useRouter();
  const { guard, dialog } = useStepUp();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  async function post(body: object) {
    const r = await fetch("/api/seo/search/key", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { ok: r.ok, status: r.status, j: (await r.json().catch(() => ({}))) as { error?: string; stepUp?: boolean; email?: string } };
  }
  async function pick(f: File | undefined) {
    if (!f) return;
    setBusy(true); setMsg(null);
    const key = await f.text();
    const r = await guard(() => post({ action: "upload", key }), (x) => x.status === 403 && x.j.stepUp === true);
    setBusy(false);
    if (!r.ok) return setMsg({ ok: false, text: r.j.error ?? "Не получилось загрузить ключ." });
    setMsg({ ok: true, text: `Ключ загружен: ${r.j.email}. Файл с компьютера можно удалить.` });
    router.refresh();
  }
  return (
    <div className="mt-3 flex flex-col gap-2">
      <label className={clsx("btn btn-primary min-h-[44px] self-start", busy && "pointer-events-none opacity-60")}>
        {busy ? "Загружаем…" : email ? "Заменить файл ключа" : "Выбрать файл ключа (.json)"}
        <input type="file" accept=".json,application/json" className="sr-only" disabled={busy} onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }} />
      </label>
      {msg && <p role={msg.ok ? "status" : "alert"} className={msg.ok ? "text-sm text-ok-text" : "text-sm text-bad-text"}>{msg.text}</p>}
      {dialog}
    </div>
  );
}
