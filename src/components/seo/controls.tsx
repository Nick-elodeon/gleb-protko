"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { send } from "@/components/ads/api";
import { InfoTip } from "@/components/ui/info-tip";

type Biz = "polar" | "homestory";

/** The site of the brand from «Знания» (http → https: the audit takes only https). */
const siteOf = (sites: Partial<Record<Biz, string>> | undefined, b: Biz) => (sites?.[b] ?? "").trim().replace(/^http:\/\//iu, "https://");

export function SeoStart({ businesses, defaultBiz, sites, defaultUrl, activeId }: { businesses: Biz[]; defaultBiz?: Biz; sites?: Partial<Record<Biz, string>>; defaultUrl: string; activeId: string | null }) {
  const router = useRouter();
  const first = defaultBiz && businesses.includes(defaultBiz) ? defaultBiz : businesses[0];
  // the last checked address of this brand, else its site from «Знания»; a brand switch changes the field only while it holds such an
  // automatic value — an address the person typed stays
  const [url, setUrl] = useState(defaultUrl || siteOf(sites, first));
  const [biz, setBizRaw] = useState<Biz>(first);
  const setBiz = (b: Biz) => {
    const auto = !url.trim() || url === defaultUrl || businesses.some((x) => siteOf(sites, x) === url);
    setBizRaw(b);
    if (auto) setUrl(siteOf(sites, b));
  };
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!activeId) return;
    const t = setInterval(() => router.refresh(), 2500);
    return () => clearInterval(t);
  }, [activeId, router]);
  async function start(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr(null);
    const r = await send<{ run: { id: string } }>("/api/seo", { business: biz, url });
    setBusy(false);
    if (!r.ok) return setErr(r.error);
    router.push(`/content/seo?run=${r.data.run.id}`); router.refresh();
  }
  async function cancel() {
    if (!activeId) return;
    const r = await send(`/api/seo/${activeId}`, { action: "cancel" });
    if (!r.ok) setErr(r.error); else router.refresh();
  }
  return (
    <form onSubmit={start} className="card mb-6 grid gap-3 p-4 sm:grid-cols-[1fr_auto_auto] sm:items-end">
      <label className="text-sm"><span className="mb-1 block text-muted">Адрес сайта (только https)</span><input className="input w-full" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.lv" required inputMode="url" autoComplete="url" /></label>
      {businesses.length > 1 ? <label className="text-sm"><span className="mb-1 block text-muted">Бренд</span><select className="input" value={biz} onChange={(e) => setBiz(e.target.value as Biz)}>{businesses.map((b) => <option key={b} value={b}>{b === "polar" ? "Polar" : "HomeStory"}</option>)}</select></label> : <span />}
      {activeId ? <button type="button" className="btn" onClick={cancel}>Остановить проверку</button> : <button className="btn btn-primary" disabled={busy}>{busy ? "Запускаем…" : "Проверить сайт"}</button>}
      <p className="text-xs text-muted sm:col-span-3">До 50 страниц за 45 секунд. Сайт не меняем.<InfoTip text="Проверяем заголовки, описания, ссылки, разметку, скорость ответа. Уважаем robots.txt, внутренние адреса закрыты." /></p>
      {err && <p role="alert" className="text-sm text-bad-text sm:col-span-3">{err}</p>}
    </form>
  );
}

export function SeoActions({ runId }: { runId: string }) {
  const router = useRouter();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  async function tasks() {
    setBusy(true);
    const r = await send<{ created: number; existing: number }>(`/api/seo/${runId}`, { action: "tasks" });
    setBusy(false);
    setMsg(r.ok ? { ok: true, text: r.data.created ? `Создано задач: ${r.data.created}.` : "Эти задачи уже созданы." } : { ok: false, text: r.error });
    if (r.ok) router.refresh();
  }
  async function copy() {
    const r = await fetch(`/api/seo/${runId}?format=summary`).then((x) => x.json()).catch(() => null);
    if (r?.text) { try { await navigator.clipboard.writeText(r.text); setMsg({ ok: true, text: "Краткий итог скопирован." }); } catch { setMsg({ ok: false, text: "Не удалось скопировать: выделите текст вручную." }); } }
    else setMsg({ ok: false, text: r?.error ?? "Не получилось." });
  }
  return (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <button className="btn btn-primary" onClick={tasks} disabled={busy}>Задачи на главное</button>
      <button className="btn" onClick={copy}>Скопировать краткий итог</button>
      <a className="btn" href={`/api/seo/${runId}?format=csv`}>Скачать CSV</a>
      {msg && <span role={msg.ok ? "status" : "alert"} className={`text-sm ${msg.ok ? "text-ok-text" : "text-bad-text"}`}>{msg.text}</span>}
    </div>
  );
}
