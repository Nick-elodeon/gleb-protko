"use client";
// lint-copy-disable-file: технические подсказки подключения (внутри «Для исполнителя»/«?»), длинные строки старые
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api, errorMessage } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { DateInput } from "@/components/ui/date-input";

type Biz = "polar" | "homestory";
const URL_ = "/api/competitors";

function useAction(url = URL_) {
  const router = useRouter(); const toast = useToast(); const [busy, setBusy] = useState(false);
  async function run<T = unknown>(body: unknown, ok?: (r: T) => string): Promise<T | null> {
    if (busy) return null; setBusy(true);
    try { const r = await api<T>(url, { method: "POST", body }); if (ok) toast.ok(ok(r)); router.refresh(); return r; } catch (e) { toast.error(e); return null; } finally { setBusy(false); }
  }
  return { run, busy };
}

export function AddCompetitorForm({ business }: { business: Biz }) {
  const { run, busy } = useAction();
  const [name, setName] = useState(""); const [domain, setDomain] = useState(""); const [page, setPage] = useState(""); const [person, setPerson] = useState(false);
  return (
    <form className="card space-y-2 p-3" onSubmit={async (e) => { e.preventDefault(); const r = await run({ action: "add", business, name, domains: domain.split(/[\s,;]+/).filter(Boolean), metaPageId: page.trim() || undefined, kind: person ? "person" : "business" }, () => "Конкурент добавлен"); if (r) { setName(""); setDomain(""); setPage(""); } }}>
      <h3 className="text-sm font-semibold">Добавить конкурента</h3>
      <label className="block text-xs text-muted" htmlFor={`cn-${business}`}>Название</label>
      <input id={`cn-${business}`} className="input w-full" value={name} onChange={(e) => setName(e.target.value)} minLength={2} maxLength={80} required placeholder="Например: Ледяной клуб" />
      <label className="block text-xs text-muted" htmlFor={`cd-${business}`}>Сайт (можно несколько через запятую)</label>
      <input id={`cd-${business}`} className="input w-full" value={domain} onChange={(e) => setDomain(e.target.value)} maxLength={300} placeholder="example.lv" inputMode="url" />
      <label className="block text-xs text-muted" htmlFor={`cp-${business}`}>Номер страницы Facebook (по желанию, для библиотеки рекламы)</label>
      <input id={`cp-${business}`} className="input w-full" value={page} onChange={(e) => setPage(e.target.value)} maxLength={30} inputMode="numeric" placeholder="1234567890" />
      <label className="flex min-h-[44px] items-center gap-2 text-sm"><input type="checkbox" checked={person} onChange={(e) => setPerson(e.target.checked)} />Это частное лицо (блогер, ИП): храним только ссылку, без текстов и картинок</label>
      <button className="btn-primary min-h-[44px]" type="submit" disabled={busy}>Добавить</button>
    </form>
  );
}

export function EventButtons({ business, id }: { business: Biz; id: string }) {
  const { run, busy } = useAction();
  return (
    <span className="flex flex-wrap gap-2">
      <button type="button" className="btn-ghost min-h-[44px]" disabled={busy} onClick={() => run({ action: "event", business, id, what: "seen" })}>Показать</button>
      <button type="button" className="btn-ghost min-h-[44px]" disabled={busy} onClick={() => run({ action: "event", business, id, what: "dismiss" })}>Не важно</button>
    </span>
  );
}

export function RefreshButton({ business }: { business: Biz }) {
  const { run, busy } = useAction();
  return <button type="button" className="btn-ghost min-h-[44px]" disabled={busy} onClick={() => run({ action: "refresh", business }, () => "Снимки поставлены в очередь: лимит поставщика проверяется перед каждым")}>Обновить снимки</button>;
}

export function WatchToggle({ business, keywordId, on, label }: { business: Biz; keywordId: string; on: boolean; label: string }) {
  const { run, busy } = useAction();
  return <label className="flex min-h-[44px] items-center gap-2 text-sm"><input type="checkbox" checked={on} disabled={busy} onChange={(e) => run({ action: "watch", business, keywordId, on: e.target.checked })} /><span>Следить: {label}</span></label>;
}

export function WatchHotButton({ business }: { business: Biz }) {
  const { run, busy } = useAction();
  return <button type="button" className="btn-ghost min-h-[44px]" disabled={busy} onClick={() => run<{ added: number }>({ action: "watch_hot", business }, (r) => `Ключей добавлено к наблюдению: ${r.added}`)}>Следить за 30 горячими ключами</button>;
}

export function ProposeKeyButton({ business, keywordId }: { business: Biz; keywordId: string }) {
  const { run, busy } = useAction();
  return <button type="button" className="btn-ghost min-h-[44px]" disabled={busy} onClick={() => run<{ created: boolean }>({ action: "propose_key", business, keywordId }, (r) => (r.created ? "Карточка создана: она в «Ассистенте»" : "Карточка по этому ключу уже есть"))}>Предложить ключ</button>;
}

export function AddDomainForm({ business, id }: { business: Biz; id: string }) {
  const { run, busy } = useAction(); const [d, setD] = useState("");
  return (
    <form className="flex flex-wrap items-center gap-2" onSubmit={async (e) => { e.preventDefault(); if (await run({ action: "add_domain", business, id, domain: d }, () => "Сайт добавлен")) setD(""); }}>
      <label className="sr-only" htmlFor={`ad-${id}`}>Ещё один сайт</label>
      <input id={`ad-${id}`} className="input min-w-0 flex-1 basis-40" value={d} onChange={(e) => setD(e.target.value)} placeholder="ещё один сайт: example.lv" maxLength={200} required />
      <button className="btn-ghost min-h-[44px]" type="submit" disabled={busy}>Добавить сайт</button>
    </form>
  );
}

export function ObservationForm({ business, competitorId }: { business: Biz; competitorId: string }) {
  const { run, busy } = useAction(); const [url, setUrl] = useState(""); const [text, setText] = useState("");
  return (
    <form className="space-y-2" onSubmit={async (e) => { e.preventDefault(); if (await run({ action: "observation", business, competitorId, url: url.trim() || undefined, text: text.trim() || undefined }, () => "Наблюдение добавлено")) { setUrl(""); setText(""); } }}>
      <h4 className="text-sm font-semibold">Добавить наблюдение вручную</h4>
      <label className="block text-xs text-muted" htmlFor={`ou-${competitorId}`}>Ссылка на объявление в библиотеке рекламы</label>
      <input id={`ou-${competitorId}`} className="input w-full" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://www.facebook.com/ads/library/?id=…" maxLength={600} inputMode="url" />
      <label className="block text-xs text-muted" htmlFor={`ot-${competitorId}`}>Текст объявления (по желанию)</label>
      <textarea id={`ot-${competitorId}`} className="input min-h-[88px] w-full" value={text} onChange={(e) => setText(e.target.value)} maxLength={2000} />
      <button className="btn-ghost min-h-[44px]" type="submit" disabled={busy || (!url.trim() && !text.trim())}>Сохранить</button>
    </form>
  );
}

export function SettingsForm({ business, s }: { business: Biz; s: { enabled: boolean; location: string; device: "mobile" | "desktop"; hotExtra: boolean; ourDomains: string[] } }) {
  const { run, busy } = useAction();
  const [location, setLocation] = useState(s.location); const [device, setDevice] = useState(s.device); const [hot, setHot] = useState(s.hotExtra); const [on, setOn] = useState(s.enabled); const [ours, setOurs] = useState(s.ourDomains.join(", "));
  return (
    <form className="space-y-2" onSubmit={async (e) => { e.preventDefault(); await run({ action: "settings", business, enabled: on, location, device, hotExtra: hot, ourDomains: ours.split(/[\s,;]+/).filter(Boolean) }, () => "Настройки сохранены"); }}>
      <label className="flex min-h-[44px] items-center gap-2 text-sm"><input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} />Снимать выдачу по этому бизнесу</label>
      <label className="block text-xs text-muted" htmlFor={`loc-${business}`}>Место (как у поставщика)</label>
      <input id={`loc-${business}`} className="input w-full" value={location} onChange={(e) => setLocation(e.target.value)} maxLength={80} required />
      <label className="block text-xs text-muted" htmlFor={`dev-${business}`}>Устройство</label>
      <select id={`dev-${business}`} className="input w-full" value={device} onChange={(e) => setDevice(e.target.value as "mobile" | "desktop")}><option value="mobile">Телефон</option><option value="desktop">Компьютер</option></select>
      <label className="flex min-h-[44px] items-center gap-2 text-sm"><input type="checkbox" checked={hot} onChange={(e) => setHot(e.target.checked)} />Ещё два снимка в день (15:00 и 20:00) по горячим ключам</label>
      <label className="block text-xs text-muted" htmlFor={`our-${business}`}>Наши сайты (чтобы отличать себя от конкурентов; страницы из «Ключевых слов» добавляются сами)</label>
      <input id={`our-${business}`} className="input w-full" value={ours} onChange={(e) => setOurs(e.target.value)} maxLength={300} placeholder="polar.lv, example.lv" />
      <button className="btn-primary min-h-[44px]" type="submit" disabled={busy}>Сохранить</button>
    </form>
  );
}

/** Auction Insights upload: the file is read in the browser (UTF-8 or UTF-16 with a BOM both decode with `readAsText`) and parsed on the server. */
export function AuctionUpload({ business }: { business: Biz }) {
  const router = useRouter(); const toast = useToast(); const [busy, setBusy] = useState(false); const [result, setResult] = useState<{ rows: number; locale: string; period: { from: string; to: string }; warnings: string[]; unknownDomains: string[] } | null>(null);
  const [from, setFrom] = useState(""); const [to, setTo] = useState(""); const [needPeriod, setNeedPeriod] = useState(false);
  async function send(file: File) {
    if (file.size > 2_000_000) { toast.show({ text: "Файл больше 2 МБ: это не отчёт Auction Insights.", tone: "bad" }); return; }
    setBusy(true);
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const text = (buf[0] === 0xff && buf[1] === 0xfe) ? new TextDecoder("utf-16le").decode(buf) : new TextDecoder("utf-8").decode(buf);
      const r = await api<NonNullable<typeof result>>("/api/competitors/auction", { method: "POST", body: { business, text, periodFrom: from || undefined, periodTo: to || undefined } });
      setResult(r); setNeedPeriod(false); toast.ok(`Загружено строк: ${r.rows}`); router.refresh();
    } catch (e) { if (/период/i.test(errorMessage(e))) setNeedPeriod(true); toast.error(e); } finally { setBusy(false); }
  }
  return (
    <div className="space-y-2">
      <p className="text-sm text-ink-2">Google Ads → Инсайты → Отчёты → Статистика аукционов (Auction insights) → за прошлую неделю, понедельник — воскресенье → Скачать .csv. Работает на русском, латышском и английском.</p>
      <label className="btn-ghost inline-flex min-h-[44px] cursor-pointer items-center" htmlFor={`au-${business}`}>{busy ? "Загружаем…" : "Загрузить файл .csv"}</label>
      <input id={`au-${business}`} className="sr-only" type="file" accept=".csv,text/csv,text/plain" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; if (f) void send(f); e.target.value = ""; }} />
      {needPeriod && (
        <div className="flex flex-wrap items-center gap-2 text-sm"><span>В файле нет периода: укажите его и загрузите файл ещё раз.</span>
          <label className="sr-only" htmlFor={`pf-${business}`}>С</label><DateInput id={`pf-${business}`} className="input" value={from} onChange={(e) => setFrom(e.target.value)} />
          <label className="sr-only" htmlFor={`pt-${business}`}>По</label><DateInput id={`pt-${business}`} className="input" value={to} onChange={(e) => setTo(e.target.value)} /></div>
      )}
      {result && <div role="status" className="rounded-lg border border-line p-3 text-sm"><p>Период {result.period.from} — {result.period.to}, язык файла {result.locale.toUpperCase()}, строк {result.rows}.</p>{result.warnings.map((w) => <p key={w} className="text-warn-text">{w}</p>)}{result.unknownDomains.length > 0 && <p className="text-ink-2">Домены, которых нет в списке конкурентов: {result.unknownDomains.slice(0, 8).join(", ")}.</p>}</div>}
    </div>
  );
}

/** Радар: прочитать библиотеку рекламы Meta сейчас (не чаще 3 раз в час). */
export function RadarRefreshButton({ business }: { business: Biz }) {
  const { run, busy } = useAction();
  return <button type="button" className="btn-ghost min-h-[44px]" disabled={busy} onClick={() => void run<{ fetched: number; created: number; stopped: string | null }>({ action: "radar_refresh", business }, (r) => r.stopped && r.stopped !== "no_pages" ? "Библиотека не ответила, попробуйте позже" : `Прочитано объявлений: ${r.fetched}, новых: ${r.created}`)}>{busy ? "Читаем…" : "Обновить сейчас"}</button>;
}

/** Радар: страница Facebook конкурента по ссылке или номеру. */
export function RadarPageForm({ business, id, name }: { business: Biz; id: string; name: string }) {
  const { run, busy } = useAction();
  const [link, setLink] = useState("");
  return (
    <form className="flex flex-wrap items-end gap-2" onSubmit={async (e) => { e.preventDefault(); const r = await run({ action: "radar_page", business, id, link }, () => "Страница добавлена"); if (r) setLink(""); }}>
      <label className="min-w-0 flex-1 text-xs text-muted" htmlFor={`rp-${id}`}>{name}: ссылка на страницу Facebook или её номер
        <input id={`rp-${id}`} className="input mt-0.5 w-full" value={link} onChange={(e) => setLink(e.target.value)} maxLength={300} required placeholder="facebook.com/profile.php?id=123" />
      </label>
      <button className="btn-primary min-h-[44px]" type="submit" disabled={busy}>Добавить</button>
    </form>
  );
}
