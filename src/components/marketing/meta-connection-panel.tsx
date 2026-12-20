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
import type { AdBindingRule, AdAccount } from "@/lib/db/schema";
import type { BindingPreview } from "@/lib/ads/binding";
import { DateInput } from "@/components/ui/date-input";

type Choice = "polar" | "homestory" | "prefix" | "off";
export type CredView = { id: string; status: string; health: string; secretHint: string | null; scopes: string[]; expiresAt: string | null; healthCheckedAt: string | null; hasSecret: boolean; unreadable: boolean } | null;
export type AccView = Pick<AdAccount, "externalId" | "name" | "currency" | "timezone" | "status" | "payerEntity" | "lastError" | "syncState"> & { choice: Choice; needsRate: boolean; campaigns: number; moneyStored: boolean; meta: Record<string, unknown>; syncedAt: string | null };
type RuleView = Pick<AdBindingRule, "id" | "kind" | "pattern" | "business" | "priority" | "objectExternalId">;

const CHOICES: [Choice, string][] = [["polar", "Polar"], ["homestory", "HomeStory"], ["prefix", "По названию кампании"], ["off", "Не использовать"]];
const BIZ_NAME = { polar: "Polar", homestory: "HomeStory" } as const;
const TONE: Record<string, StatusTone> = { ok: "done", expiring: "waiting", broken: "problem", unknown: "muted" };
const HEALTH: Record<string, string> = { ok: "Работает", expiring: "Скоро закончится", broken: "Нужно переподключить", unknown: "Не проверено" };
const eur = (cents: number) => `${(cents / 100).toLocaleString("ru-RU", { maximumFractionDigits: 0 })} €`;
const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Riga" }) : "ещё не было");
const JOBS: [string, string][] = [["structure", "Кампании"], ["today", "Сегодня"], ["backfill", "28 дней"], ["breakdowns", "Срезы"], ["activities", "Журнал"]];

type Json = Record<string, unknown> & { error?: string; stepUp?: boolean };

export function MetaConnectionPanel({ credential, accounts, rules, today }: { credential: CredView; accounts: AccView[]; rules: RuleView[]; today: string }) {
  const router = useRouter();
  const toast = useToast();
  const { guard, dialog } = useStepUp();
  const { ask, dialog: askDialog } = useConfirm();
  const [pending, start] = useTransition();
  const [token, setToken] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);
  const live = credential && credential.status === "active";

  async function post(url: string, body: object): Promise<{ ok: boolean; status: number; j: Json }> {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = (await r.json().catch(() => ({}))) as Json;
    return { ok: r.ok, status: r.status, j };
  }
  /** One POST that asks for the authenticator code when the server says so, then repeats by itself. */
  const secure = (url: string, body: object) => guard(() => post(url, body), (r) => r.status === 403 && r.j.stepUp === true);
  const fail = (j: Json): void => { toast.show({ text: j.error ?? "Не получилось", tone: "bad" }); };

  const connect = (e: React.FormEvent) => { e.preventDefault(); start(async () => {
    const r = await secure("/api/integrations/meta-ads", { action: "connect", token: token.trim() });
    if (!r.ok) return fail(r.j);
    setToken(""); setWarnings((r.j.warnings as string[]) ?? []);
    toast.ok("Ключ сохранён. Привяжите кабинеты.");
    router.refresh();
  }); };
  const simple = (body: object, ok: string, secured = false) => start(async () => {
    const r = secured ? await secure("/api/integrations/meta-ads", body) : await post("/api/integrations/meta-ads", body);
    if (!r.ok) return fail(r.j);
    toast.ok(ok); router.refresh();
  });

  return (
    <div className="space-y-5">
      {askDialog}
      <section className="card space-y-3 p-4" aria-labelledby="meta-status">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="meta-status" className="text-lg font-semibold">Meta Ads (Facebook и Instagram)</h2>
          {credential ? <StatusPill tone={TONE[credential.health] ?? "muted"}>{credential.status === "broken" ? HEALTH.broken : HEALTH[credential.health] ?? "—"}</StatusPill> : <StatusPill tone="muted">Не подключено</StatusPill>}
        </div>
        {credential ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted">Ключ доступа</dt><dd className="num">{credential.secretHint ?? "…"}{credential.unreadable ? " (доступ нужно выдать заново: попросите исполнителя)" : ""}</dd>
            <dt className="text-muted">Действует до</dt><dd>{credential.expiresAt ? new Date(credential.expiresAt).toLocaleDateString("ru-RU") : "не истекает"}</dd>
            <dt className="text-muted">Проверен</dt><dd>{when(credential.healthCheckedAt)}</dd>
          </dl>
        ) : <p className="text-sm text-muted">Пока цифры берутся из загруженного файла. Подключение даёт расход, показы и заявки по кампаниям без ручной загрузки. Панель только смотрит: менять кампании она не умеет.</p>}
        {credential?.health === "expiring" && <p role="status" className="rounded-lg border border-warn/30 bg-warn/[0.06] p-3 text-sm">Доступ скоро закончится. Попросите исполнителя выдать новый: старый перестанет работать сразу.</p>}
        {credential && live && (
          <div className="flex flex-wrap gap-2">
            <button className="btn min-h-[44px]" disabled={pending} onClick={() => simple({ action: "check" }, "Доступ проверен")}>Проверить доступ</button>
            <button className="btn-ghost min-h-[44px] text-bad-text" disabled={pending} onClick={async () => { if (await ask({ title: t("common.confirm.metaOff.title"), text: t("common.confirm.metaOff.text"), ok: t("common.confirm.metaOff.ok"), no: t("common.confirm.metaOff.no"), danger: true })) simple({ action: "disconnect" }, "Meta отключена, доступ удалён", true); }}>Отключить</button>
          </div>
        )}
      </section>

      {(!credential || !live) && (
        <section className="card space-y-3 p-4" aria-label="Подключить кабинет">
          <h3 className="font-semibold">{credential ? "Нужен новый доступ" : "Подключить кабинет"}</h3>
          <p className="text-sm text-ink-2">Подключение делает исполнитель, один раз. Нажмите кнопку: появится задача, дальше он всё настроит сам.</p>
          <AskExecutor />
          <TechFold>
            {credential && credential.scopes.length > 0 && <p className="text-muted">Права: {credential.scopes.join(", ")}</p>}
        <form onSubmit={connect} className="space-y-3" aria-labelledby="meta-connect">
          <h3 id="meta-connect" className="font-semibold">{credential ? "Ввести ключ заново" : "Ключ доступа Meta"}</h3>
          <ol className="list-decimal space-y-1 pl-5 text-sm text-ink-2">
            <li>В Meta Business Suite создайте системного пользователя и назначьте ему оба рекламных кабинета («Просмотр результатов»).</li>
            <li>Создайте ключ доступа с правом <b>ads_read</b> (срок «никогда не истекает»).</li>
            <li>Вставьте его сюда. Ключ не присылайте в чат, Telegram или почту: он вводится только здесь и хранится в зашифрованном виде.</li>
          </ol>
          <label className="block"><span className="label">Ключ доступа системного пользователя</span>
            <input type="password" autoComplete="off" spellCheck={false} className="input w-full" value={token} onChange={(e) => setToken(e.target.value)} placeholder="EAA…" />
          </label>
          <button className="btn-primary min-h-[44px]" disabled={pending || token.trim().length < 20}>{pending ? "Проверяем…" : "Проверить и сохранить"}</button>
        </form>
          </TechFold>
        </section>
      )}
      {warnings.length > 0 && <ul className="card space-y-1 p-4 text-sm text-ink-2" role="status">{warnings.map((w) => <li key={w}>{w}</li>)}</ul>}

      {credential && accounts.length > 0 && (
        <section className="space-y-3" aria-labelledby="meta-accounts">
          <h3 id="meta-accounts" className="text-lg font-semibold">Кабинеты и бизнесы</h3>
          <p className="text-sm text-muted">Пока кабинет не привязан, данные из него не читаются. Выберите, чей он: Polar, HomeStory, или «по названию кампании», если в кабинете вперемешку (кампании HomeStory в кабинете Polar уйдут к HomeStory по префиксу).</p>
          {accounts.map((a) => <AccountCard key={a.externalId} a={a} today={today} secure={secure} post={post} onDone={() => router.refresh()} />)}
        </section>
      )}

      {credential && accounts.length > 0 && <RulesCard rules={rules} secure={secure} post={post} today={today} onDone={() => router.refresh()} />}
      {dialog}
    </div>
  );
}

type PostFn = (url: string, body: object) => Promise<{ ok: boolean; status: number; j: Json }>;

function PreviewBox({ p, from, setFrom, today, onConfirm, onCancel, busy }: { p: BindingPreview; from: string; setFrom: (v: string) => void; today: string; onConfirm: () => void; onCancel: () => void; busy: boolean }) {
  return (
    <div className="space-y-2 rounded-xl border border-warn/30 bg-warn/[0.06] p-3 text-sm" role="status">
      <p className="font-semibold">{p.moved.length ? `Переедет: кампаний ${p.moved.length}, ${eur(p.spendCents)}, дней ${p.days}.` : "Расход не переедет: у кампаний бизнес не меняется."}</p>
      {p.moved.slice(0, 5).map((m) => <p key={m.externalId} className="text-ink-2">{m.name || m.externalId}: {m.from ? BIZ_NAME[m.from] : "не распределено"} → {m.to ? BIZ_NAME[m.to] : "не распределено"}, {eur(m.spendCents)}</p>)}
      {p.moved.length > 5 && <p className="text-muted">…и ещё {p.moved.length - 5}.</p>}
      {p.pattern && <p className="text-ink-2">Шаблон подходит к {p.pattern.matchingCount} из {p.pattern.total} текущих кампаний{p.pattern.matching.length ? `: ${p.pattern.matching.slice(0, 3).join(", ")}${p.pattern.matchingCount > 3 ? "…" : ""}` : ""}.</p>}
      {p.warnings.map((w) => <p key={w} className="text-ink-2">{w}</p>)}
      <label className="block"><span className="label">Пересчитать с даты</span><DateInput max={today} value={from} onChange={(e) => setFrom(e.target.value)} className="input w-full max-w-[200px]" /></label>
      <p className="text-xs text-muted">Закрытые месяцы не пересчитываются. Файлы, которые вы загрузили сами, не меняются. Открытые решения по этим кампаниям будут отменены.</p>
      <div className="flex flex-wrap gap-2"><button className="btn-primary min-h-[44px]" disabled={busy} onClick={onConfirm}>Пересчитать и сохранить</button><button className="btn-ghost min-h-[44px]" onClick={onCancel}>Отмена</button></div>
    </div>
  );
}

function AccountCard({ a, today, secure, post, onDone }: { a: AccView; today: string; secure: (u: string, b: object) => Promise<{ ok: boolean; status: number; j: Json }>; post: PostFn; onDone: () => void }) {
  const toast = useToast();
  const [busy, start] = useTransition();
  const [pick, setPick] = useState<Choice | null>(null);
  const [preview, setPreview] = useState<BindingPreview | null>(null);
  const [from, setFrom] = useState(today.slice(0, 8) + "01");
  const [payer, setPayer] = useState(a.payerEntity ?? "");
  const [rate, setRate] = useState("");
  const biz = a.meta?.businessName ? String(a.meta.businessName) : null;
  const fail = (j: Json): void => { toast.show({ text: j.error ?? "Не получилось", tone: "bad" }); };

  const choose = (c: Choice) => start(async () => {
    if (c === a.choice) return;
    setPick(c); setPreview(null);
    if (a.moneyStored && c !== "off") {
      const r = await post("/api/integrations/meta-ads/accounts", { action: "preview", accountId: a.externalId, choice: c, from });
      if (!r.ok) { setPick(null); return fail(r.j); }
      const p = r.j.preview as BindingPreview | null;
      if (p && p.moved.length) { setPreview(p); return; }
    }
    await apply(c, undefined);
  });
  async function apply(c: Choice, expect: number | undefined) {
    const r = await secure("/api/integrations/meta-ads/accounts", { action: "bind", accountId: a.externalId, choice: c, from, ...(expect !== undefined ? { expectSpendCents: expect } : {}) });
    if (!r.ok) return fail(r.j);
    setPick(null); setPreview(null); toast.ok(c === "off" ? "Кабинет не используется" : "Привязано. Загрузка данных началась: первые цифры появятся через несколько минут."); onDone();
  }
  const saveRate = () => start(async () => {
    const r = await post("/api/integrations/meta-ads/fx", { action: "manual", currency: a.currency, day: today, rate: Number(rate.replace(",", ".")) });
    if (!r.ok) return fail(r.j); toast.ok("Курс сохранён"); onDone();
  });
  const ecb = () => start(async () => { const r = await post("/api/integrations/meta-ads/fx", { action: "ecb" }); if (!r.ok) return fail(r.j); toast.ok("Курсы ЕЦБ загружены"); onDone(); });
  const refresh = (job: string) => start(async () => { const r = await post("/api/integrations/meta-ads/sync", { job, accountId: a.externalId }); if (!r.ok) return fail(r.j); toast.ok("Обновление поставлено в очередь"); });

  return (
    <div data-biz={a.choice === "polar" || a.choice === "homestory" ? a.choice : undefined} className={a.choice === "polar" || a.choice === "homestory" ? "card space-y-3 border-l-4 border-l-brand p-4" : "card space-y-3 p-4"}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <div className="min-w-0"><p className="truncate font-semibold">{a.name}</p><p className="num text-xs text-muted">{a.externalId} · {a.currency} · {a.timezone}{biz ? ` · ${biz}` : ""}</p></div>
        {a.status !== "active" && <StatusPill tone="problem">{a.status === "disabled" ? "Кабинет отключён в Meta" : a.status === "unsettled" ? "Долг по оплате" : a.status}</StatusPill>}
      </div>
      <div role="radiogroup" aria-label={`Чей кабинет ${a.name}`} className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
        {CHOICES.map(([c, label]) => (
          <button key={c} type="button" role="radio" aria-checked={a.choice === c} disabled={busy} onClick={() => choose(c)}
            className={clsx("min-h-[44px] rounded-xl border px-2 text-sm font-semibold", a.choice === c ? "border-primary bg-primary/10 text-ink" : "border-line text-ink-2 hover:bg-stone-2", pick === c && "ring-2 ring-primary/40")}>{label}</button>
        ))}
      </div>
      {preview && pick && <PreviewBox p={preview} from={from} setFrom={setFrom} today={today} busy={busy} onCancel={() => { setPick(null); setPreview(null); }} onConfirm={() => start(() => apply(pick, preview.spendCents))} />}
      {a.choice === "prefix" && <p className="text-xs text-muted">Каждая кампания уходит бизнесу по префиксу названия (правила ниже). Остальные остаются «Не распределено»: их видит только владелец.</p>}
      {a.needsRate && (
        <div role="alert" className="space-y-2 rounded-xl border border-bad/30 bg-bad/[0.05] p-3 text-sm">
          <p className="font-semibold">Нужен курс {a.currency}: кабинет не в евро, расход не складывается с евро без курса.</p>
          <div className="flex flex-wrap items-end gap-2">
            <button className="btn min-h-[44px]" disabled={busy} onClick={ecb}>Загрузить курс ЕЦБ</button>
            <label className="block"><span className="label">или свой курс ({a.currency} за 1 €)</span><input inputMode="decimal" className="input w-28" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="1,08" /></label>
            <button className="btn min-h-[44px]" disabled={busy || !rate.trim()} onClick={saveRate}>Сохранить</button>
          </div>
        </div>
      )}
      <label className="block"><span className="label">Юрлицо-плательщик (для учёта; необязательно)</span>
        <div className="flex gap-2"><input className="input min-w-0 flex-1" value={payer} maxLength={120} onChange={(e) => setPayer(e.target.value)} placeholder="SIA …" />
          <button className="btn min-h-[44px]" disabled={busy || payer === (a.payerEntity ?? "")} onClick={() => start(async () => { const r = await post("/api/integrations/meta-ads/accounts", { action: "payer", accountId: a.externalId, payerEntity: payer.trim() || null }); if (!r.ok) return fail(r.j); toast.ok("Сохранено"); onDone(); })}>Сохранить</button></div></label>
      {a.choice !== "off" && (
        <div className="space-y-1.5">
          <p className="text-xs font-semibold text-muted">Загрузка данных{a.syncedAt ? ` · обновлено ${when(a.syncedAt)}` : ""}</p>
          <ul className="grid grid-cols-1 gap-x-4 gap-y-0.5 text-xs sm:grid-cols-2">
            {JOBS.map(([k, label]) => { const s = a.syncState?.[k as keyof typeof a.syncState]; return <li key={k} className="flex justify-between gap-2"><span className="text-ink-2">{label}</span><span className={s?.ok === false ? "text-bad-text" : "text-muted"}>{s ? `${s.ok ? "" : "ошибка · "}${when(s.at)}` : "ещё не было"}</span></li>; })}
          </ul>
          {a.lastError && <p className="text-xs text-bad-text">{a.lastError}</p>}
          <button className="btn min-h-[44px]" disabled={busy} onClick={() => refresh("today")}>Обновить сейчас</button>
        </div>
      )}
    </div>
  );
}

function RulesCard({ rules, secure, post, today, onDone }: { rules: RuleView[]; secure: (u: string, b: object) => Promise<{ ok: boolean; status: number; j: Json }>; post: PostFn; today: string; onDone: () => void }) {
  const toast = useToast();
  const [busy, start] = useTransition();
  const [draft, setDraft] = useState<{ id?: string; pattern: string; business: "polar" | "homestory" } | null>(null);
  const [change, setChange] = useState<object | null>(null);
  const [preview, setPreview] = useState<BindingPreview | null>(null);
  const [from, setFrom] = useState(today.slice(0, 8) + "01");
  const fail = (j: Json): void => { toast.show({ text: j.error ?? "Не получилось", tone: "bad" }); };
  const prefix = rules.filter((r) => r.kind === "prefix");
  const manual = rules.filter((r) => r.kind === "manual");

  const ask = (c: object) => start(async () => {
    const r = await post("/api/integrations/meta-ads/rules", { change: c, preview: true, from });
    if (!r.ok) return fail(r.j);
    setChange(c); setPreview(r.j.preview as BindingPreview);
  });
  const confirm = () => start(async () => {
    if (!change || !preview) return;
    const r = await secure("/api/integrations/meta-ads/rules", { change, from, expectSpendCents: preview.spendCents });
    if (!r.ok) return fail(r.j);
    toast.ok("Правило сохранено, данные пересчитаны"); setChange(null); setPreview(null); setDraft(null); onDone();
  });
  return (
    <section className="card space-y-3 p-4" aria-labelledby="meta-rules">
      <h3 id="meta-rules" className="font-semibold">Правила по названию кампании</h3>
      <p className="text-sm text-muted">Порядок: ручная привязка, затем префикс, затем кабинет. Шаблон — регулярное выражение, регистр не важен. Перед сохранением панель покажет, какие кампании и сколько евро переедут.</p>
      <ul className="divide-y divide-line">
        {prefix.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-2 py-2">
            <code className="min-w-0 flex-1 break-all text-xs">{r.pattern}</code><span className="text-sm font-semibold">{BIZ_NAME[r.business]}</span>
            <button className="btn-ghost min-h-[44px]" disabled={busy} onClick={() => setDraft({ id: r.id, pattern: r.pattern ?? "", business: r.business })}>Изменить</button>
            <button className="btn-ghost min-h-[44px] text-bad-text" disabled={busy} onClick={() => ask({ type: "rule_delete", id: r.id })}>Удалить</button>
          </li>))}
        {!prefix.length && <li className="py-2 text-sm text-muted">Правил нет: кампании уходят по кабинету или остаются «Не распределено».</li>}
      </ul>
      {manual.length > 0 && <p className="text-xs text-muted">Ручных привязок: {manual.length}.</p>}
      {draft ? (
        <div className="space-y-2">
          <label className="block"><span className="label">Шаблон</span><input className="input w-full font-mono" value={draft.pattern} onChange={(e) => setDraft({ ...draft, pattern: e.target.value })} placeholder="^(prc|polar)(?![a-z0-9])" /></label>
          <div role="radiogroup" aria-label="Бизнес правила" className="grid grid-cols-2 gap-1.5">
            {(["polar", "homestory"] as const).map((b) => <button key={b} type="button" role="radio" aria-checked={draft.business === b} onClick={() => setDraft({ ...draft, business: b })} className={clsx("min-h-[44px] rounded-xl border text-sm font-semibold", draft.business === b ? "border-primary bg-primary/10" : "border-line")}>{BIZ_NAME[b]}</button>)}
          </div>
          <div className="flex gap-2"><button className="btn-primary min-h-[44px]" disabled={busy || !draft.pattern.trim()} onClick={() => ask({ type: "rule_upsert", ...(draft.id ? { id: draft.id } : {}), pattern: draft.pattern, business: draft.business })}>Посмотреть, что переедет</button><button className="btn-ghost min-h-[44px]" onClick={() => { setDraft(null); setPreview(null); }}>Отмена</button></div>
        </div>
      ) : <button className="btn min-h-[44px]" onClick={() => setDraft({ pattern: "", business: "polar" })}>Добавить правило</button>}
      {preview && <PreviewBox p={preview} from={from} setFrom={setFrom} today={today} busy={busy} onConfirm={confirm} onCancel={() => { setPreview(null); setChange(null); }} />}
    </section>
  );
}
