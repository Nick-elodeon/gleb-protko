"use client";
// lint-copy-disable-file: технические подсказки подключения (внутри «Для исполнителя»/«?»), длинные строки старые
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { StatusPill, useToast, type StatusTone } from "@/components/ui/index";
import { TechFold, AskExecutor } from "@/components/ui/tech-fold";
import { useStepUp } from "@/components/security/step-up";
import { useConfirm } from "@/components/ui/confirm";
import { t } from "@/i18n";
import type { BindingPreview } from "@/lib/ads/binding";
import type { CredView } from "./meta-connection-panel";
import { DateInput } from "@/components/ui/date-input";

type Choice = "polar" | "homestory" | "prefix" | "off";
export type GAccView = { externalId: string; name: string; currency: string; timezone: string; status: string; lastError: string | null; choice: Choice; needsRate: boolean; campaigns: number; moneyStored: boolean; syncedAt: string | null; accessLevel: string | null; isManager: boolean };
export type OpsView = { used: number; limit: number; pct: number; level: "ok" | "slow" | "essential" | "stop"; tier: string };

const CHOICES: [Choice, string][] = [["polar", "Polar"], ["homestory", "HomeStory"], ["prefix", "По названию кампании"], ["off", "Не использовать"]];
const BIZ_NAME = { polar: "Polar", homestory: "HomeStory" } as const;
const TONE: Record<string, StatusTone> = { ok: "done", expiring: "waiting", broken: "problem", unknown: "muted" };
const HEALTH: Record<string, string> = { ok: "Работает", expiring: "Скоро закончится", broken: "Нужно переподключить", unknown: "Не проверено" };
const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Riga" }) : "ещё не было");
const eur = (cents: number) => `${(cents / 100).toLocaleString("ru-RU", { maximumFractionDigits: 0 })} €`;
type Json = Record<string, unknown> & { error?: string; stepUp?: boolean };
const API = "/api/integrations/google-ads";

/** «Подключения → Google Ads» (M2-1): the JSON key of a service account is pasted HERE (step-up first), never into a chat. Read only: the panel changes nothing in the cabinet. */
export function GoogleConnectionPanel({ credential, accounts, ops, today, script }: { credential: CredView; accounts: GAccView[]; ops: OpsView; today: string;
  /** data comes from the Google Ads script (no key): then Google IS connected, read only; the key below is an optional extra */
  script?: { lastAt: string | null; fresh: boolean } }) {
  const router = useRouter(); const toast = useToast(); const { guard, dialog } = useStepUp(); const { ask, dialog: askDialog } = useConfirm(); const [pending, start] = useTransition();
  const [secretText, setSecretText] = useState(""); const [login, setLogin] = useState(""); const [ids, setIds] = useState(""); const [tier, setTier] = useState<"explorer" | "basic">("explorer");
  const [devToken, setDevToken] = useState(""); const [prod, setProd] = useState(false); const [warnings, setWarnings] = useState<string[]>([]);
  const live = credential && credential.status === "active";
  async function post(url: string, body: object): Promise<{ ok: boolean; status: number; j: Json }> {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { ok: r.ok, status: r.status, j: (await r.json().catch(() => ({}))) as Json };
  }
  const secure = (url: string, body: object) => guard(() => post(url, body), (r) => r.status === 403 && r.j.stepUp === true);
  const fail = (j: Json): void => { toast.show({ text: j.error ?? "Не получилось", tone: "bad" }); };
  const connect = (e: React.FormEvent) => { e.preventDefault(); start(async () => {
    const r = await secure(API, { action: "connect", secretText, loginCustomerId: login.trim() || undefined, customerIds: ids.split(/[\s,;]+/).map((x) => x.replace(/\D/g, "")).filter(Boolean), tier, developerToken: devToken.trim() || undefined, consentInProduction: prod });
    if (!r.ok) return fail(r.j);
    setSecretText(""); setDevToken(""); setWarnings((r.j.warnings as string[]) ?? []); toast.ok("Ключ сохранён. Привяжите аккаунты."); router.refresh();
  }); };
  const simple = (body: object, ok: string, secured = false) => start(async () => { const r = secured ? await secure(API, body) : await post(API, body); if (!r.ok) return fail(r.j); toast.ok(ok); router.refresh(); });

  return (
    <div className="space-y-5">
      {askDialog}
      <section className="card space-y-3 p-4" aria-labelledby="g-status">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="g-status" className="text-lg font-semibold">Google Ads</h2>
          {credential ? <StatusPill tone={TONE[credential.health] ?? "muted"}>{credential.status === "broken" ? HEALTH.broken : HEALTH[credential.health] ?? "—"}</StatusPill>
            : script?.lastAt ? <StatusPill tone={script.fresh ? "done" : "waiting"}>{script.fresh ? "Подключено через скрипт" : "Скрипт молчит"}</StatusPill>
            : <StatusPill tone="muted">Не подключено</StatusPill>}
        </div>
        {credential ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted">Ключ доступа</dt><dd className="num">{credential.secretHint ?? "…"}{credential.unreadable ? " (доступ нужно выдать заново: попросите исполнителя)" : ""}</dd>
            <dt className="text-muted">Проверен</dt><dd>{when(credential.healthCheckedAt)}</dd>
          </dl>
        ) : script?.lastAt ? <p className="text-sm text-muted">Данные идут из кабинета через скрипт Google Ads: кампании, группы, ключевые слова, поисковые запросы. Последняя загрузка {when(script.lastAt)}. Ключ API ниже нужен только для объёмов запросов (Keyword Planner); без него всё остальное работает.</p>
        : <p className="text-sm text-muted">Пока расход Google вводится вручную на «Обзоре». Подключение даёт кампании, ключевые слова, поисковые запросы и объёмы запросов. Панель только читает: менять кабинет она не умеет.</p>}
        {ops.level !== "ok" && credential && <p role="status" className="rounded-lg border border-warn/30 bg-warn/[0.06] p-3 text-sm">{ops.level === "stop" ? "Лимит операций на сегодня исчерпан: обновление продолжится завтра." : ops.level === "essential" ? "Лимит операций близко: обновляется только главное." : "Лимит операций близко: обновление реже до завтра."}</p>}
        {credential?.health === "expiring" && <p role="status" className="rounded-lg border border-warn/30 bg-warn/[0.06] p-3 text-sm">Доступ скоро закончится. Попросите исполнителя продлить его.</p>}
        {credential && live && (
          <div className="flex flex-wrap gap-2">
            <button className="btn min-h-[44px]" disabled={pending} onClick={() => simple({ action: "check" }, "Доступ проверен")}>Проверить доступ</button>
            <button className="btn-ghost min-h-[44px] text-bad-text" disabled={pending} onClick={async () => { if (await ask({ title: t("common.confirm.googleOff.title"), text: t("common.confirm.googleOff.text"), ok: t("common.confirm.googleOff.ok"), no: t("common.confirm.googleOff.no"), danger: true })) simple({ action: "disconnect" }, "Google Ads отключён, ключ удалён", true); }}>Отключить</button>
          </div>
        )}
        {credential && <TechFold><p className="text-muted">Операций за сутки: {ops.used.toLocaleString("ru-RU")} из {ops.limit.toLocaleString("ru-RU")} ({String(ops.pct).replace(".", ",")} %), уровень {ops.tier === "basic" ? "расширенный" : "базовый"}.</p></TechFold>}
      </section>

      {(!credential || !live) && (
        <section className="card space-y-3 p-4" aria-label="Подключить Google Ads">
          <h3 className="font-semibold">{credential ? "Нужен новый доступ" : "Подключить Google Ads"}</h3>
          <p className="text-sm text-ink-2">Подключение делает исполнитель, один раз. Нажмите кнопку: появится задача, дальше он всё настроит сам.</p>
          <AskExecutor />
          <TechFold>
        <form onSubmit={connect} className="space-y-3" aria-labelledby="g-connect">
          <h3 id="g-connect" className="font-semibold">{credential ? "Ввести ключ заново" : "Ключ доступа Google"}</h3>
          <ol className="list-decimal space-y-1 pl-5 text-sm text-ink-2">
            <li>В Google Cloud создайте свой проект (под аккаунтом бизнеса) с подключённой оплатой и включите «Google Ads API».</li>
            <li>Создайте сервисный аккаунт и JSON-ключ. В Google Ads добавьте адрес сервисного аккаунта пользователем с доступом «Только чтение».</li>
            <li>Если рабочие аккаунты отвечают, что проект не одобрен для рабочего доступа, подайте заявку на уровень Explorer в Google Ads API Center: пока проект на тестовом уровне, боевых данных не будет.</li>
            <li>Вставьте JSON сюда. Ключ не присылайте в чат, Telegram или почту: он вводится только здесь и хранится в зашифрованном виде.</li>
          </ol>
          <label className="block"><span className="label">JSON-ключ сервисного аккаунта</span>
            <textarea className="input min-h-[120px] w-full font-mono text-xs" autoComplete="off" spellCheck={false} value={secretText} onChange={(e) => setSecretText(e.target.value)} placeholder='{"type":"service_account", …}' /></label>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="block"><span className="label">ID управляющего аккаунта (если есть)</span><input className="input w-full" inputMode="numeric" value={login} onChange={(e) => setLogin(e.target.value)} placeholder="123-456-7890" maxLength={20} /></label>
            <label className="block"><span className="label">Только эти аккаунты (ID через запятую)</span><input className="input w-full" value={ids} onChange={(e) => setIds(e.target.value)} placeholder="все найденные" maxLength={200} /></label>
            <label className="block"><span className="label">Уровень доступа проекта</span><select className="input w-full" value={tier} onChange={(e) => setTier(e.target.value as "explorer" | "basic")}><option value="explorer">Базовый (2 880 операций в сутки)</option><option value="basic">Расширенный (15 000 операций в сутки)</option></select></label>
            <label className="block"><span className="label">Ключ разработчика (необязательно)</span><input type="password" autoComplete="off" className="input w-full" value={devToken} onChange={(e) => setDevToken(e.target.value)} maxLength={100} /></label>
          </div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={prod} onChange={(e) => setProd(e.target.checked)} />Это вход через пользователя, экран согласия в рабочем режиме</label>
          <button className="btn-primary min-h-[44px]" disabled={pending || secretText.trim().length < 20}>{pending ? "Проверяем…" : "Проверить и сохранить"}</button>
        </form>
          </TechFold>
        </section>
      )}
      {warnings.length > 0 && <ul className="card space-y-1 p-4 text-sm text-ink-2" role="status">{warnings.map((w) => <li key={w}>{w}</li>)}</ul>}

      {accounts.length > 0 && (
        <section className="space-y-3" aria-labelledby="g-accounts">
          <h3 id="g-accounts" className="text-lg font-semibold">Аккаунты и бизнесы</h3>
          <p className="text-sm text-muted">Пока аккаунт не привязан, данные из него не читаются. Выберите, чей он, или «по названию кампании», если в аккаунте вперемешку.</p>
          {accounts.filter((a) => !a.isManager).map((a) => <AccountCard key={a.externalId} a={a} today={today} secure={secure} post={post} apiLive={Boolean(live)} onDone={() => router.refresh()} />)}
        </section>
      )}
      {dialog}
    </div>
  );
}

type PostFn = (url: string, body: object) => Promise<{ ok: boolean; status: number; j: Json }>;
function AccountCard({ a, today, secure, post, apiLive, onDone }: { a: GAccView; today: string; secure: PostFn; post: PostFn; apiLive: boolean; onDone: () => void }) {
  const toast = useToast(); const [busy, start] = useTransition();
  const [pick, setPick] = useState<Choice | null>(null); const [preview, setPreview] = useState<BindingPreview | null>(null); const [from, setFrom] = useState(today.slice(0, 8) + "01");
  const fail = (j: Json): void => { toast.show({ text: j.error ?? "Не получилось", tone: "bad" }); };
  const choose = (c: Choice) => start(async () => {
    if (c === a.choice) return;
    setPick(c); setPreview(null);
    if (a.moneyStored && c !== "off") {
      const r = await post(`${API}/accounts`, { action: "preview", accountId: a.externalId, choice: c, from });
      if (!r.ok) { setPick(null); return fail(r.j); }
      const p = r.j.preview as BindingPreview | null;
      if (p && p.moved.length) { setPreview(p); return; }
    }
    await apply(c, undefined);
  });
  async function apply(c: Choice, expect: number | undefined) {
    const r = await secure(`${API}/accounts`, { action: "bind", accountId: a.externalId, choice: c, from, ...(expect !== undefined ? { expectSpendCents: expect } : {}) });
    if (!r.ok) return fail(r.j);
    setPick(null); setPreview(null); toast.ok(c === "off" ? "Аккаунт не используется" : "Привязано. Загрузка данных началась: первые цифры появятся через несколько минут."); onDone();
  }
  const refresh = (job: string) => start(async () => { const r = await post(`${API}/sync`, { job, accountId: a.externalId }); if (!r.ok) return fail(r.j); toast.ok("Обновление поставлено в очередь"); });
  return (
    <div data-biz={a.choice === "polar" || a.choice === "homestory" ? a.choice : undefined} className={a.choice === "polar" || a.choice === "homestory" ? "card space-y-3 border-l-4 border-l-brand p-4" : "card space-y-3 p-4"}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <div className="min-w-0"><p className="truncate font-semibold">{a.name}</p><p className="num text-xs text-muted">{a.externalId} · {a.currency} · {a.timezone}</p></div>
        {a.accessLevel === "test" && <StatusPill tone="problem">Тестовый аккаунт</StatusPill>}
      </div>
      <div role="radiogroup" aria-label={`Чей аккаунт ${a.name}`} className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
        {CHOICES.map(([c, label]) => <button key={c} type="button" role="radio" aria-checked={a.choice === c} disabled={busy} onClick={() => choose(c)} className={clsx("min-h-[44px] rounded-xl border px-2 text-sm font-semibold", a.choice === c ? "border-primary bg-primary/10 text-ink" : "border-line text-ink-2 hover:bg-stone-2", pick === c && "ring-2 ring-primary/40")}>{label}</button>)}
      </div>
      {preview && pick && (
        <div className="space-y-2 rounded-xl border border-warn/30 bg-warn/[0.06] p-3 text-sm" role="status">
          <p className="font-semibold">Переедет: кампаний {preview.moved.length}, {eur(preview.spendCents)}, дней {preview.days}.</p>
          {preview.moved.slice(0, 5).map((m) => <p key={m.externalId} className="text-ink-2">{m.name || m.externalId}: {m.from ? BIZ_NAME[m.from] : "не распределено"} → {m.to ? BIZ_NAME[m.to] : "не распределено"}</p>)}
          <label className="block"><span className="label">Пересчитать с даты</span><DateInput max={today} value={from} onChange={(e) => setFrom(e.target.value)} className="input w-full max-w-[200px]" /></label>
          <div className="flex flex-wrap gap-2"><button className="btn-primary min-h-[44px]" disabled={busy} onClick={() => start(() => apply(pick, preview.spendCents))}>Пересчитать и сохранить</button><button className="btn-ghost min-h-[44px]" onClick={() => { setPick(null); setPreview(null); }}>Отмена</button></div>
        </div>
      )}
      {a.needsRate && <p role="alert" className="rounded-xl border border-bad/30 bg-bad/[0.05] p-3 text-sm"><span className="font-semibold">Нужен курс {a.currency}.</span> Загрузите курс ЕЦБ на карточке Meta выше: он общий для всех кабинетов.</p>}
      {a.choice !== "off" && (
        <div className="space-y-1.5">
          <p className="text-xs font-semibold text-muted">Загрузка данных{a.syncedAt ? ` · обновлено ${when(a.syncedAt)}` : ""}</p>
          {a.lastError && <p className="text-xs text-bad-text">{a.lastError}</p>}
          {apiLive ? <button className="btn min-h-[44px]" disabled={busy} onClick={() => refresh("today")}>Обновить сейчас</button> : <p className="text-xs text-muted">Данные приходят от скрипта Google Ads или из загрузки отчёта.</p>}
        </div>
      )}
    </div>
  );
}
