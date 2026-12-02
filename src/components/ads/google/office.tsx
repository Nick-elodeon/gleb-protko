import Link from "next/link";
import clsx from "clsx";
import type { AdsOfficeReport } from "@/lib/db/schema/ads-office";
import { CONFIDENCE_RU, ROLE_FOCUS, ROLE_TITLE, type ExpertNote, type OfficeAction, type OfficeFacts, type OfficeReport, type RoleKey } from "@/lib/ads/office/types";
import { BIZ_LABEL } from "./labels";
import { OfficePoller, OfficeRunButton } from "./office-actions";

const ruDate = (d: string) => d.split("-").reverse().join(".");
const when = (d: Date | string | null) => (d ? new Date(d).toLocaleString("ru-RU", { timeZone: "Europe/Riga", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
/** Cost of the run in euros (the gateway counts in cents with fractions). */
export const costText = (cents: number) => `${(cents / 100).toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const STATUS: Record<string, string> = { queued: "в очереди", running: "работает", done: "готов", failed: "ошибка" };
const ROLES: RoleKey[] = ["ppc", "performance", "analyst", "local", "devil", "chief"];
const SEV = { high: "bg-bad/10 text-bad-text", medium: "bg-warn/10 text-warn-text", low: "bg-stone-2 text-ink-2" } as const;
const SEV_RU = { high: "важно", medium: "заметно", low: "мелочь" } as const;

export function OfficeIntro() {
  return (
    <div className="card mb-4 p-4 text-sm">
      <h2 className="text-base font-semibold">Кто работает в офисе</h2>
      <ul className="mt-2 grid gap-1.5 md:grid-cols-2">
        {ROLES.map((r) => <li key={r}><b>{ROLE_TITLE[r]}</b> — <span className="text-ink-2">{ROLE_FOCUS[r]}</span></li>)}
      </ul>
      <p className="mt-2 text-xs text-muted">Все читают одни и те же цифры кабинета за полные дни, по вчера.</p>
      <p className="text-xs text-muted">Действие без подтверждённых цифр показано отдельно. Кабинет не меняется.</p>
    </div>
  );
}

export function OfficeHistory({ rows }: { rows: AdsOfficeReport[] }) {
  if (!rows.length) return <p className="text-sm text-muted">Отчётов ещё не было.</p>;
  return (
    <ul className="card divide-y divide-line text-sm" aria-label="Отчёты офиса">
      {rows.map((r) => (
        <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
          <Link href={`/ads/google/office/${r.id}`} className="font-semibold text-primary hover:underline">{ruDate(String(r.periodFrom))} — {ruDate(String(r.periodTo))}</Link>
          <span className={clsx("chip text-xs", r.status === "done" ? "bg-ok/10 text-ok-text" : r.status === "failed" ? "bg-bad/10 text-bad-text" : "bg-warn/10 text-warn-text")}>{STATUS[r.status] ?? r.status}</span>
          {r.status === "done" && <span className="text-xs text-muted">{r.mode === "ai" ? "ИИ" : "по правилам"} · {costText(r.costCents)}</span>}
          <span className="ml-auto text-xs text-muted">{when(r.createdAt)}</span>
        </li>
      ))}
    </ul>
  );
}

function EvidenceList({ ev }: { ev: OfficeAction["evidence"] }) {
  if (!ev.length) return null;
  return <ul className="mt-1.5 flex flex-wrap gap-1.5">{ev.map((e, i) => <li key={i} className="chip border border-line text-xs"><span className="text-muted">{e.metric}:</span>&nbsp;<b className="num">{e.value}</b></li>)}</ul>;
}

function ActionCard({ a, dim }: { a: OfficeAction; dim?: boolean }) {
  return (
    <li className={clsx("card p-4", dim && "opacity-75")}>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="num rounded-lg bg-ink px-2 py-0.5 text-sm font-bold text-white">{a.priority}</span>
        <h3 className="min-w-0 flex-1 text-base font-semibold">{a.title}</h3>
        <span className="chip bg-stone-2 text-xs">{a.area}</span><span className="chip bg-stone-2 text-xs">{a.horizon}</span>
        <span className={clsx("chip text-xs", a.confidence === "high" ? "bg-ok/10 text-ok-text" : a.confidence === "low" ? "bg-warn/10 text-warn-text" : "bg-stone-2")}>{CONFIDENCE_RU[a.confidence]}</span>
      </div>
      <p className="mt-2 whitespace-pre-line text-sm">{a.what}</p>
      {a.why && <p className="mt-1 text-sm text-ink-2">Почему: {a.why}</p>}
      <EvidenceList ev={a.evidence} />
      <div className="mt-2 grid gap-1 text-xs text-ink-2 sm:grid-cols-2">
        {a.expectedEffect && <p>Что даст: {a.expectedEffect}</p>}
        {a.risk && <p>Риск: {a.risk}</p>}
      </div>
      {a.challenge && <p className="mt-1.5 rounded-lg bg-warn/[0.07] px-2 py-1 text-xs">Адвокат дьявола: {a.challenge}</p>}
      {a.dropped && a.dropped.length > 0 && <p className="mt-1 text-xs text-muted">Убрано цифр, которых нет в данных: {a.dropped.length}.</p>}
    </li>
  );
}

function ExpertCard({ n }: { n: ExpertNote }) {
  return (
    <details className="card p-3">
      <summary className="flex cursor-pointer list-none flex-wrap items-baseline gap-x-2">
        <b>{ROLE_TITLE[n.role]}</b>
        <span className="text-xs text-muted">{n.mode === "failed" ? "не ответил" : n.mode === "ai" ? "ИИ" : "правила"}</span>
        {n.headline && <span className="w-full text-sm text-ink-2">{n.headline}</span>}
      </summary>
      {n.mode === "failed" && n.error && <p className="mt-2 text-xs text-bad-text">{n.error}</p>}
      {n.findings.length > 0 && <ul className="mt-2 space-y-2 text-sm">{n.findings.map((f, i) => (
        <li key={i}><span className={clsx("chip mr-1 text-xs", SEV[f.severity])}>{SEV_RU[f.severity]}</span><b>{f.title}</b><p className="text-ink-2">{f.detail}</p><EvidenceList ev={f.evidence} /></li>
      ))}</ul>}
      {n.actions.length > 0 && <><h4 className="mt-3 text-sm font-semibold">Предлагает</h4><ul className="mt-1 space-y-2 text-sm">{n.actions.map((a, i) => (
        <li key={i}><b>{a.title}</b><p className="text-ink-2">{a.why}</p>{a.impact && <p className="text-xs text-muted">Эффект: {a.impact}</p>}<EvidenceList ev={a.evidence} /></li>
      ))}</ul></>}
      {n.challenges && n.challenges.length > 0 && <ul className="mt-2 space-y-2 text-sm">{n.challenges.map((c, i) => (
        <li key={i}><span className={clsx("chip mr-1 text-xs", c.verdict === "drop" ? "bg-bad/10 text-bad-text" : c.verdict === "keep" ? "bg-ok/10 text-ok-text" : "bg-warn/10 text-warn-text")}>{c.verdict === "drop" ? "не делать" : c.verdict === "keep" ? "согласен" : "осторожно"}</span><b>{c.target}</b><p className="text-ink-2">{c.objection}</p><EvidenceList ev={c.evidence} /></li>
      ))}</ul>}
      {n.questions.length > 0 && <><h4 className="mt-3 text-sm font-semibold">Вопросы</h4><ul className="mt-1 list-disc pl-5 text-sm">{n.questions.map((q, i) => <li key={i}>{q}</li>)}</ul></>}
    </details>
  );
}

function FactsFold({ f }: { f: OfficeFacts }) {
  const t = f.totals;
  return (
    <details className="card mt-4 p-3 text-sm">
      <summary className="cursor-pointer font-semibold">Цифры, которые читал офис</summary>
      <p className="mt-2">Расход {t.spend_eur} €, показы {t.impressions}, клики {t.clicks}, кликабельность {t.ctr_pct ?? "—"} %, цена клика {t.cpc_eur ?? "—"} €, конверсии Google {t.conversions}, цена конверсии {t.cost_per_conversion_eur ?? "—"} €, ценность {t.conversion_value_eur} €.</p>
      <p className="mt-1">Кампаний: {f.campaigns.length}, групп: {f.ad_groups.length}, ключей: {f.keywords.length}, запросов: {f.search_terms.terms}. Заявок CRM: {f.crm.leads}.</p>
      {f.data_quality.notes.length > 0 && <ul className="mt-1 list-disc pl-5 text-xs text-muted">{f.data_quality.notes.map((x, i) => <li key={i}>{x}</li>)}</ul>}
      <pre className="mt-2 max-h-96 overflow-auto rounded-lg bg-stone-2/60 p-2 text-xs">{JSON.stringify(f, null, 1)}</pre>
    </details>
  );
}

export function OfficeReportView({ r, canRun }: { r: AdsOfficeReport; canRun: boolean }) {
  const f = r.facts as unknown as OfficeFacts;
  const rep = r.report as unknown as OfficeReport | null;
  const experts = (r.experts ?? []) as unknown as ExpertNote[];
  const active = r.status === "queued" || r.status === "running";
  return (
    <div data-biz={r.business}>
      <OfficePoller id={r.id} active={active} />
      <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
        <span className="chip bg-stone-2">{BIZ_LABEL[r.business]}</span>
        <span className="chip bg-stone-2">{ruDate(String(r.periodFrom))} — {ruDate(String(r.periodTo))}</span>
        <span className="text-muted">Создан {when(r.createdAt)} · {r.mode === "ai" ? "ИИ" : "по правилам"} · стоимость {costText(r.costCents)}</span>
        {canRun && !active && <span className="ml-auto"><OfficeRunButton business={r.business} p={r.periodKey} force /></span>}
      </div>
      {active && (
        <div role="status" className="card mb-4 p-4">
          <p className="font-semibold">{r.stage || "Работаем"}…</p>
          <div className="mt-2 h-2 rounded bg-stone-2"><div className="h-2 rounded bg-primary transition-all" style={{ width: `${Math.max(5, r.progress)}%` }} /></div>
          <p className="mt-2 text-xs text-muted">Обычно 2–5 минут. Страница обновится сама.</p>
        </div>
      )}
      {r.status === "failed" && <p role="alert" className="mb-4 rounded-xl border border-bad/40 bg-bad/[0.05] px-3 py-2.5 text-sm">Анализ не получился: {r.error ?? "ошибка"}</p>}
      {r.note && <p className="mb-4 rounded-xl border border-warn/40 bg-warn/[0.07] px-3 py-2.5 text-sm">{r.note}</p>}
      {rep && (
        <>
          <section aria-label="Итог" className="card mb-4 p-4">
            <h2 className="text-base font-semibold">Итог</h2>
            {rep.verdict && <p className="mt-1 text-base font-semibold">{rep.verdict}</p>}
            <p className="mt-1 whitespace-pre-line text-sm">{rep.summary}</p>
            <p className="mt-2 text-xs text-muted">Конверсии — данные Google, не подтверждённые продажи. Кабинет не менялся.</p>
          </section>
          <h2 className="mb-2 text-base font-semibold">Что сделать (по приоритету)</h2>
          {rep.actions.length === 0 ? <p className="mb-4 text-sm text-muted">Действий, подтверждённых цифрами, нет.</p> : <ol className="mb-4 space-y-3">{rep.actions.map((a) => <ActionCard key={a.priority} a={a} />)}</ol>}
          {rep.unverified.length > 0 && (
            <details className="mb-4">
              <summary className="cursor-pointer text-sm font-semibold">Без подтверждения цифрами ({rep.unverified.length})</summary>
              <p className="mt-1 text-xs text-muted">Цифры этих предложений не нашлись в данных: это не совет, а повод проверить.</p>
              <ol className="mt-2 space-y-3">{rep.unverified.map((a, i) => <ActionCard key={i} a={a} dim />)}</ol>
            </details>
          )}
          <div className="mb-4 grid gap-3 md:grid-cols-3">
            {[["Чего не хватает в данных", rep.dataGaps], ["Где эксперты разошлись", rep.disagreements], ["Что наблюдать", rep.watch]].map(([title, xs]) => (
              <div key={title as string} className="card p-3 text-sm">
                <h3 className="font-semibold">{title as string}</h3>
                {(xs as string[]).length ? <ul className="mt-1 list-disc pl-5">{(xs as string[]).map((x, i) => <li key={i}>{x}</li>)}</ul> : <p className="mt-1 text-muted">—</p>}
              </div>
            ))}
          </div>
        </>
      )}
      {experts.length > 0 && (
        <section aria-label="Мнения экспертов" className="space-y-2">
          <h2 className="text-base font-semibold">Мнения экспертов</h2>
          {experts.map((n) => <ExpertCard key={n.role} n={n} />)}
        </section>
      )}
      {f && f.totals && <FactsFold f={f} />}
    </div>
  );
}
