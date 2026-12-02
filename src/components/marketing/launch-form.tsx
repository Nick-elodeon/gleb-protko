"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { api, errorMessage } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";

type Biz = "polar" | "homestory";
export type LaunchSetup = {
  business: Biz; name: string; actionsOn: boolean; stopped: boolean; isOwner: boolean;
  accounts: { id: string; name: string; currency: string; mode: "off" | "test" | "live"; isTest: boolean; write: boolean; payer: string }[];
  page: string | null; instagram: string | null; caps: string | null; capsHref: string;
};
export type LaunchRowView = {
  id: string; status: string; statusText: string; name: string; objective: string; daily: string; max: string; dates: string; text: string; link: string;
  error: string | null; isTest: boolean; campaignId: string | null; steps: string[];
};
type PostView = { id: string; title: string; caption: string; images: { id: string; key: string }[] };
type DraftView = { id: string; postId: string | null; campaignName: string; headline: string; primaryText: string; cta: string; link: string; ready: boolean };

const MODE = { off: "выключено", test: "только тест", live: "боевой" } as const;
const CTA: [string, string][] = [["LEARN_MORE", "Подробнее"], ["BOOK_NOW", "Записаться"], ["SIGN_UP", "Зарегистрироваться"], ["CONTACT_US", "Связаться"], ["SHOP_NOW", "Купить"]];
const ctaOf = (t: string) => (/запис|pierakst|book/i.test(t) ? "BOOK_NOW" : /куп|pirk|shop/i.test(t) ? "SHOP_NOW" : /связ|sazin|contact/i.test(t) ? "CONTACT_US" : "LEARN_MORE");
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

function useLaunchAction() {
  const router = useRouter(); const toast = useToast(); const [busy, setBusy] = useState<string | null>(null);
  async function run(key: string, url: string, body: unknown, ok: string) {
    if (busy) return null; setBusy(key);
    try { const r = await api<Record<string, unknown>>(url, { method: "POST", body }); toast.ok(ok); router.refresh(); return r; } catch (e) { toast.error(errorMessage(e)); return null; } finally { setBusy(null); }
  }
  return { run, busy };
}

/** Что ещё нужно, чтобы запуск сработал: каждая строка с местом, где это сделать. */
function Checklist({ s, account }: { s: LaunchSetup; account: LaunchSetup["accounts"][number] | null }) {
  const items: { ok: boolean; text: string; href?: string }[] = [
    { ok: s.accounts.length > 0, text: s.accounts.length ? `Кабинет Meta привязан к ${s.name}` : `Нет кабинета Meta, привязанного к ${s.name}`, href: "/marketing/connections" },
    { ok: !!account?.write, text: account?.write ? "Ключ доступа Meta может создавать рекламу" : "У ключа доступа Meta нет права создавать рекламу (ads_management)", href: "/marketing/connections" },
    { ok: s.actionsOn, text: s.actionsOn ? "Изменения в кабинетах включены" : "Изменения в кабинетах выключены (включает владелец)", href: "/marketing/connections" },
    { ok: !!account && account.mode !== "off", text: account ? `Режим кабинета: ${MODE[account.mode]}${account.isTest ? ", тестовый кабинет" : ""}` : "Режим кабинета неизвестен", href: "/marketing/connections" },
    { ok: !!s.caps, text: s.caps ?? "Не заданы потолок в день и бюджет на месяц", href: s.capsHref },
    { ok: !!s.page, text: s.page ? `Страница Facebook: ${s.page}${s.instagram ? `, Instagram: ${s.instagram}` : ""}` : "Нет подключённой страницы Facebook", href: "/marketing/connections" },
    { ok: !s.stopped, text: s.stopped ? "Включён аварийный стоп" : "Аварийный стоп выключен" },
  ];
  return (
    <ul className="space-y-1 text-sm" aria-label="Что нужно для запуска">
      {items.map((i) => <li key={i.text} className={i.ok ? "text-ok-text" : "text-warn-text"}>{i.ok ? "✓" : "!"} {i.text}{!i.ok && i.href && <> · <Link className="underline" href={i.href}>открыть</Link></>}</li>)}
    </ul>
  );
}

export function LaunchList({ rows }: { rows: LaunchRowView[] }) {
  const { run, busy } = useLaunchAction();
  if (!rows.length) return null;
  const act = (id: string, action: string, ok: string) => run(`${id}:${action}`, `/api/ads/launches/${id}`, { action }, ok);
  return (
    <ul className="space-y-2" aria-label="Запуски">
      {rows.map((r) => (
        <li key={r.id} className="card space-y-1 p-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2"><b>{r.name}</b><span className={r.status === "active" ? "text-ok-text" : /failed|unknown/.test(r.status) ? "text-bad-text" : "text-muted"}>{r.statusText}{r.isTest ? " · тест" : ""}</span></div>
          <p className="text-muted">{r.objective} · {r.daily} в день · {r.dates} · не больше {r.max} за срок</p>
          <p className="whitespace-pre-line">{r.text}</p>
          <p className="break-all text-xs text-muted">{r.link}</p>
          {r.error && <p className="text-xs text-bad-text">{r.error}</p>}
          {r.steps.length > 0 && <details className="text-xs text-muted"><summary className="cursor-pointer">Журнал</summary><ul>{r.steps.map((x, i) => <li key={i}>{x}</li>)}</ul></details>}
          <div className="flex flex-wrap gap-2 pt-1">
            {(r.status === "draft" || r.status === "create_failed") && <button type="button" className="btn-primary min-h-11" disabled={!!busy} onClick={() => act(r.id, "request_create", "Отправлено в «Решения»")}>На решение: создать</button>}
            {(r.status === "created" || r.status === "paused" || r.status === "launch_failed") && <button type="button" className="btn-primary min-h-11" disabled={!!busy} onClick={() => act(r.id, "request_launch", "Отправлено в «Решения»")}>На решение: запустить</button>}
            {(r.status === "pending_create" || r.status === "pending_launch") && <Link href="/decisions" className="btn-ghost min-h-11">Открыть «Решения»</Link>}
            {["active", "launch_unknown", "launch_failed", "launching"].includes(r.status) && r.campaignId && <button type="button" className="btn-ghost min-h-11" disabled={!!busy} onClick={() => act(r.id, "pause", "Поставлено на паузу")}>Пауза</button>}
            {["draft", "pending_create", "create_failed"].includes(r.status) && <button type="button" className="btn-ghost min-h-11" disabled={!!busy} onClick={() => act(r.id, "cancel", "Отменено")}>Отменить</button>}
            {r.campaignId && <a className="btn-ghost min-h-11" href={`https://adsmanager.facebook.com/adsmanager/manage/campaigns?selected_campaign_ids=${r.campaignId}`} target="_blank" rel="noopener noreferrer">Ads Manager</a>}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function LaunchForm({ setup, posts, drafts, today, preDraft, prePost, prefill }: { setup: LaunchSetup; posts: PostView[]; drafts: DraftView[]; today: string; preDraft: string | null; prePost: string | null; prefill?: { campaignName?: string; primaryText?: string; headline?: string; note?: string } | null }) {
  const { run, busy } = useLaunchAction();
  const d0 = drafts.find((d) => d.id === preDraft) ?? null;
  const [accountId, setAccountId] = useState(setup.accounts[0]?.id ?? "");
  const account = setup.accounts.find((a) => a.id === accountId) ?? null;
  const [draftId, setDraftId] = useState<string>(d0?.id ?? "");
  const [postId, setPostId] = useState<string>(d0?.postId ?? (posts.find((p) => p.id === prePost)?.id ?? posts[0]?.id ?? ""));
  const post = useMemo(() => posts.find((p) => p.id === postId) ?? null, [posts, postId]);
  const [imageId, setImageId] = useState<string>(post?.images[0]?.id ?? "");
  const [f, setF] = useState({
    objective: "traffic", campaignName: d0?.campaignName ?? prefill?.campaignName ?? "", primaryText: d0?.primaryText ?? prefill?.primaryText ?? post?.caption ?? "", headline: d0?.headline ?? prefill?.headline ?? "", description: "", cta: d0 ? ctaOf(d0.cta) : "LEARN_MORE",
    link: d0?.link ?? "", budget: "5", startDate: today, endDate: plusDays(today, 6), where: "country", countries: "LV", lat: "56.9496", lng: "24.1052", km: "15", place: "Рига",
    ageMin: "18", ageMax: "65", gender: "all", beneficiary: setup.name, payer: setup.accounts[0]?.payer ?? "",
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const pickDraft = (id: string) => {
    setDraftId(id);
    const d = drafts.find((x) => x.id === id);
    if (!d) return;
    if (d.postId && posts.some((p) => p.id === d.postId)) { setPostId(d.postId); setImageId(posts.find((p) => p.id === d.postId)?.images[0]?.id ?? ""); }
    setF({ ...f, campaignName: d.campaignName, primaryText: d.primaryText, headline: d.headline, cta: ctaOf(d.cta), link: d.link });
  };
  const pickPost = (id: string) => { setPostId(id); const p = posts.find((x) => x.id === id); setImageId(p?.images[0]?.id ?? ""); if (!draftId && p) setF({ ...f, primaryText: p.caption }); };
  const days = Math.max(0, Math.round((Date.parse(`${f.endDate}T00:00:00Z`) - Date.parse(`${f.startDate}T00:00:00Z`)) / 86_400_000) + 1);
  const budgetCents = Math.round(Number(f.budget.replace(",", ".")) * 100) || 0;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const spec = {
      objective: f.objective, campaignName: f.campaignName, primaryText: f.primaryText, headline: f.headline, description: f.description, cta: f.cta, link: f.link, imageAssetId: imageId,
      countries: f.where === "country" ? f.countries.split(/[\s,;]+/).map((x) => x.toUpperCase()).filter(Boolean) : [],
      radius: f.where === "radius" ? { lat: Number(f.lat), lng: Number(f.lng), km: Number(f.km), label: f.place } : null,
      ageMin: Number(f.ageMin), ageMax: Number(f.ageMax), genders: f.gender === "all" ? [] : [f.gender], dailyBudgetCents: budgetCents, startDate: f.startDate, endDate: f.endDate,
      beneficiary: f.beneficiary, payer: f.payer,
    };
    const r = await run("save", "/api/ads/launches", { business: setup.business, accountId, draftId: draftId || null, postId: postId || null, spec }, "Черновик запуска сохранён");
    if (r) setF({ ...f, campaignName: "" });
  };
  const label = "text-xs text-muted";
  return (
    <details className="card space-y-3 p-4" open={!!preDraft || !!prePost || !!prefill}>
      <summary className="cursor-pointer font-semibold">Новая реклама {setup.name}</summary>
      {prefill?.note && <p className="text-sm text-muted">{prefill.note}</p>}
      <Checklist s={setup} account={account} />
      {posts.length === 0 ? <p className="text-sm text-muted">Нет постов с картинкой: сделайте пост в «Студии». Видео — через Ads Manager.</p> : (
        <form className="grid gap-2 sm:grid-cols-2" onSubmit={submit}>
          <label className={label}>Кабинет<select className="input mt-0.5 block w-full" value={accountId} onChange={(e) => setAccountId(e.target.value)} required>{setup.accounts.map((a) => <option key={a.id} value={a.id}>{a.name} · {MODE[a.mode]}</option>)}</select></label>
          <label className={label}>Черновик объявления (по желанию)<select className="input mt-0.5 block w-full" value={draftId} onChange={(e) => pickDraft(e.target.value)}><option value="">— без черновика —</option>{drafts.map((d) => <option key={d.id} value={d.id}>{d.campaignName}{d.ready ? "" : " (не готов)"}</option>)}</select></label>
          <label className={`${label} sm:col-span-2`}>Пост<select className="input mt-0.5 block w-full" value={postId} onChange={(e) => pickPost(e.target.value)}>{posts.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</select></label>
          {post && (
            <fieldset className="sm:col-span-2"><legend className={label}>Картинка</legend>
              <div className="mt-1 flex flex-wrap gap-2">{post.images.map((im) => (
                <button key={im.id} type="button" onClick={() => setImageId(im.id)} aria-pressed={imageId === im.id} aria-label="Выбрать картинку" className={`h-20 w-20 overflow-hidden rounded border ${imageId === im.id ? "ring-2 ring-primary" : "border-line"}`}><img src={`/api/files/${im.key}`} alt="" className="h-full w-full object-cover" /></button>
              ))}</div>
            </fieldset>
          )}
          <label className={label}>Цель<select className="input mt-0.5 block w-full" value={f.objective} onChange={set("objective")}><option value="traffic">Переходы на сайт</option><option value="awareness">Охват</option></select></label>
          <label className={label}>Название кампании<input className="input mt-0.5 block w-full" value={f.campaignName} onChange={set("campaignName")} required minLength={3} maxLength={80} placeholder="Например: zapis_janvaris" /></label>
          <label className={`${label} sm:col-span-2`}>Текст объявления<textarea className="input mt-0.5 block w-full" rows={4} value={f.primaryText} onChange={set("primaryText")} required maxLength={2000} /></label>
          <label className={label}>Заголовок<input className="input mt-0.5 block w-full" value={f.headline} onChange={set("headline")} maxLength={120} /></label>
          <label className={label}>Кнопка<select className="input mt-0.5 block w-full" value={f.cta} onChange={set("cta")}>{CTA.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></label>
          <label className={`${label} sm:col-span-2`}>Страница (https://), метки UTM добавим сами<input className="input mt-0.5 block w-full" value={f.link} onChange={set("link")} required maxLength={1000} inputMode="url" /></label>
          <label className={label}>Где показывать<select className="input mt-0.5 block w-full" value={f.where} onChange={set("where")}><option value="country">Страна</option><option value="radius">Круг вокруг точки</option></select></label>
          {f.where === "country"
            ? <label className={label}>Страны (коды через запятую)<input className="input mt-0.5 block w-full" value={f.countries} onChange={set("countries")} maxLength={40} /></label>
            : <div className="grid grid-cols-2 gap-2"><label className={label}>Место<input className="input mt-0.5 block w-full" value={f.place} onChange={set("place")} maxLength={80} /></label><label className={label}>Радиус, км<input className="input mt-0.5 block w-full" value={f.km} onChange={set("km")} inputMode="numeric" /></label><label className={label}>Широта<input className="input mt-0.5 block w-full" value={f.lat} onChange={set("lat")} inputMode="decimal" /></label><label className={label}>Долгота<input className="input mt-0.5 block w-full" value={f.lng} onChange={set("lng")} inputMode="decimal" /></label></div>}
          <div className="grid grid-cols-3 gap-2"><label className={label}>Возраст от<input className="input mt-0.5 block w-full" value={f.ageMin} onChange={set("ageMin")} inputMode="numeric" /></label><label className={label}>до<input className="input mt-0.5 block w-full" value={f.ageMax} onChange={set("ageMax")} inputMode="numeric" /></label>
            <label className={label}>Кому<select className="input mt-0.5 block w-full" value={f.gender} onChange={set("gender")}><option value="all">Всем</option><option value="female">Женщинам</option><option value="male">Мужчинам</option></select></label></div>
          <label className={label}>Бюджет в день, €<input className="input mt-0.5 block w-full" value={f.budget} onChange={set("budget")} inputMode="decimal" required /></label>
          <div className="grid grid-cols-2 gap-2"><label className={label}>С<input type="date" className="input mt-0.5 block w-full" value={f.startDate} min={today} onChange={set("startDate")} required /></label><label className={label}>По<input type="date" className="input mt-0.5 block w-full" value={f.endDate} min={f.startDate} onChange={set("endDate")} required /></label></div>
          <label className={label}>Кого рекламируем (для ЕС)<input className="input mt-0.5 block w-full" value={f.beneficiary} onChange={set("beneficiary")} required maxLength={120} /></label>
          <label className={label}>Кто платит (для ЕС)<input className="input mt-0.5 block w-full" value={f.payer} onChange={set("payer")} required maxLength={120} placeholder="Название фирмы" /></label>
          <p className="text-sm sm:col-span-2">Самое большее за срок: <b>{budgetCents > 0 && days > 0 ? `${((budgetCents * days) / 100).toFixed(2).replace(".", ",")} €` : "—"}</b> ({days} дн.). Сначала сохраним черновик, затем «На решение: создать».</p>
          <button type="submit" className="btn-primary min-h-11 sm:col-span-2" disabled={!!busy || !accountId || !imageId}>Сохранить черновик</button>
        </form>
      )}
    </details>
  );
}
