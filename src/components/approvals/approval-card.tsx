"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import clsx from "clsx";
import { api } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";
import { BizChip } from "@/components/ui";
import { rigaLocalToIso } from "@/components/ui/datetime";
import type { ApprovalView } from "@/lib/approvals/views";
import { useStepUp } from "@/components/security/step-up";
import { marketingNeeds2fa } from "@/lib/auth/danger";
// 03-spec §4.3: «Решать без меня» (`rule.level_change`) goes the protected way (code). TODO(П6): replace with `decisionNeeds2fa` from auth/danger when it lands (audit/05-requests.md).
const kindNeeds2fa = (kind: string) => marketingNeeds2fa(kind) || kind === "rule.level_change" || kind === "month.close";
import { Drop, MenuItem } from "./menu";
import { RISK_BAR, RISK_TEXT, RISK_WORD, eur, fmtWhen, leftLabel, resultLine } from "./format";

export type CardProps = {
  a: ApprovalView;
  /** Called after any action that changed the approval (the page refreshes / the next card shows). */
  onDone: (what: "approved" | "rejected" | "snoozed" | "handed" | "redone" | "cancelled" | "retried") => void;
  /** Big buttons for «Разобрать по одной». */
  big?: boolean;
  owner?: boolean;
  /** The caller draws its own action bar («Разобрать по одной»). */
  hideActions?: boolean;
};

type Cand = { id: string; name: string };

/**
 * ApprovalCard (SPEC §2.4, debate-design Р3.4): what will happen → checks → why → risk, term, reversibility → actions.
 * A 3 px bar on the left carries the risk; the business is a chip (never a second bar).
 */
export function ApprovalCard({ a, onDone, big, owner, hideActions }: CardProps) {
  const toast = useToast();
  const { busy, run } = useSubmit();
  const { guard, dialog: stepUpDialog } = useStepUp();
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [when, setWhen] = useState<string>(String((a.payload as { when?: string }).when ?? "slot"));
  const NETS = [["instagram", "Instagram"], ["facebook", "Facebook"], ["threads", "Threads"]] as const;
  const [nets, setNets] = useState<string[]>(() => { const c = (a.payload as { channels?: unknown }).channels; return Array.isArray(c) && c.length ? c.map(String) : ["instagram"]; });
  const [cands, setCands] = useState<Cand[] | null>(null);
  const [custom, setCustom] = useState("");
  const [full, setFull] = useState(false);
  const pending = a.status === "pending";
  const text = typeof a.preview.text === "string" ? a.preview.text : "";
  const rows = (Array.isArray(a.preview.rows) ? a.preview.rows : []) as [string, string][];
  const imageKey = typeof a.preview.imageKey === "string" ? a.preview.imageKey : null;
  const left = pending ? leftLabel(a.expiresAt) : null;
  const anyBad = a.checks.some((c) => !c.ok);

  const call = (action: string, body: unknown, done: Parameters<CardProps["onDone"]>[0], fail: string) => run(async () => {
    try {
      const r = await api<{ message?: string; ok?: boolean }>(`/api/approvals/${a.id}/${action}`, { method: "POST", body });
      if (r.ok === false) toast.error(new Error(r.message ?? fail), fail); else toast.ok(r.message ?? "Готово");
      onDone(done);
    } catch (e) { toast.error(e, fail); }
  });
  /** Deleting client data (5E): the owner confirms with a code when 2FA is on; the 403 {stepUp} answer opens the code dialog and retries. */
  const approveGuarded = () => run(async () => {
    const edited = a.editable.includes("when") ? { when, ...(a.editable.includes("channels") ? { channels: nets } : {}) } : undefined;
    const post = async () => {
      const res = await fetch(`/api/approvals/${a.id}/decide`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ decision: "approve", ...(edited ? { editedPayload: edited } : {}) }) });
      return { res, j: (await res.json().catch(() => ({}))) as { message?: string; error?: string; ok?: boolean; stepUp?: boolean; twoFactorRequired?: boolean } };
    };
    try {
      const r = await guard(post, (x) => x.res.status === 403 && x.j.stepUp === true);
      if (!r.res.ok || r.j.ok === false) { toast.error(new Error(r.j.error ?? r.j.message ?? "Не удалось утвердить"), "Не удалось утвердить"); return; }
      toast.ok(r.j.message ?? "Готово");
      onDone("approved");
    } catch (e) { toast.error(e, "Не удалось утвердить"); }
  });
  // Marketing money actions (ads.* / mkt.*): 2FA required; a user without 2FA gets the «включите 2FA в настройках» message (403), not a bare failure.
  const approve = a.kind.startsWith("data.") || kindNeeds2fa(a.kind) ? approveGuarded : () => call("decide", { decision: "approve", editedPayload: a.editable.includes("when") ? { when, ...(a.editable.includes("channels") ? { channels: nets } : {}) } : undefined }, "approved", "Не удалось утвердить");
  const reject = () => call("decide", { decision: "reject", reason: reason.trim() || undefined }, "rejected", "Не удалось отклонить");

  useEffect(() => { setRejecting(false); setReason(""); }, [a.id]);
  const loadCands = async () => { if (cands) return; try { setCands((await api<{ items: Cand[] }>(`/api/approvals/${a.id}/candidates`, { method: "POST", body: {} })).items); } catch { setCands([]); } };

  return (
    <>
    {stepUpDialog}
    <article className={clsx("relative rounded-xl border border-line bg-white py-4 pl-5 pr-4", "before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:rounded-l-xl", RISK_BAR[a.risk])} aria-label={a.title}>
      <header className="flex flex-wrap items-start gap-x-2 gap-y-1">
        <span className="chip bg-stone-2 text-ink-2">{a.kindLabel}</span>
        {a.business && <BizChip biz={a.business} />}
        {left && <span className={clsx("ml-auto text-sm", left === "срок вышел" ? "text-bad" : "text-muted")} suppressHydrationWarning>⏱ {left}</span>}
      </header>
      <h3 className="mt-2 text-[17px] font-semibold leading-snug">{a.title}</h3>
      {a.requestedByName && <p className="text-sm text-muted">Запросил(а): {a.requestedByName}</p>}

      {a.stale && pending && (
        <div role="alert" className="mt-3 rounded-lg border border-warn/40 bg-warn/10 px-3 py-2 text-sm">
          <b>Устарел.</b> Объект изменился после запроса, утвердить по старой карточке нельзя.
          <button type="button" className="btn-ghost ml-2 min-h-[44px]" disabled={busy} onClick={() => call("redo", {}, "redone", "Не удалось переделать")}>Переделать</button>
        </div>
      )}

      <section className="mt-3" aria-label="Что произойдёт">
        <h4 className="text-label font-semibold uppercase tracking-wide text-muted">Что произойдёт</h4>
        <p className="mt-1 text-[15px]">{a.summary || a.title}</p>
        {imageKey && <img src={`/api/files/${imageKey}`} alt="" className="mt-2 max-h-56 rounded-lg border border-line object-cover" />}
        {text && (
          <div className="mt-2 rounded-lg bg-stone px-3 py-2 text-sm">
            <p className={clsx("whitespace-pre-wrap", !full && "line-clamp-3")}>{text}</p>
            {text.length > 160 && <button type="button" className="mt-1 text-xs font-semibold text-primary" aria-expanded={full} onClick={() => setFull((v) => !v)}>{full ? "Свернуть ▴" : "Показать целиком ▸"}</button>}
          </div>
        )}
        {rows.length > 0 && (
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-sm">
            {rows.map(([k, v]) => <div key={k} className="contents"><dt className="text-muted">{k}</dt><dd className="min-w-0 break-words font-medium">{v}</dd></div>)}
          </dl>
        )}
        {pending && a.editable.includes("channels") && (
          <fieldset className="mt-3"><legend className="text-sm font-semibold">Куда публиковать</legend>
            <div className="mt-1 flex flex-wrap gap-2">{NETS.map(([k, l]) => (
              <label key={k} className={clsx("chip min-h-[44px] cursor-pointer gap-2", nets.includes(k) ? "bg-primary text-white" : "bg-stone-2 text-ink-2")}>
                <input type="checkbox" className="sr-only" checked={nets.includes(k)} onChange={() => setNets((v) => v.includes(k) ? (v.length > 1 ? v.filter((x) => x !== k) : v) : [...v, k])} />{l}</label>))}</div>
            <p className="mt-1 text-xs text-muted">Без подключённого аккаунта пост уходит в ручной режим: готовится пакет, публикуете вы.</p></fieldset>
        )}
        {a.amountCents != null && <p className="mt-1 text-sm">Сумма: <b className="num">{eur(a.amountCents)}</b></p>}
      </section>

      {a.checks.length > 0 && (
        <section className="mt-3" aria-label="Проверки">
          <h4 className="text-label font-semibold uppercase tracking-wide text-muted">Проверки</h4>
          <ul className="mt-1 space-y-0.5 text-sm">
            {a.checks.map((c, i) => <li key={i} className={clsx("flex gap-2", !c.ok && "font-medium text-bad")}><span aria-hidden>{c.ok ? "✔" : "✘"}</span><span className="sr-only">{c.ok ? "пройдена:" : "не пройдена:"}</span>{c.label}</li>)}
          </ul>
        </section>
      )}

      {a.why && (
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer font-semibold text-ai">✦ Почему так предлагает ▸</summary>
          <p className="mt-1 rounded-lg bg-ai-soft px-3 py-2">{a.why}</p>
        </details>
      )}

      <p className="mt-3 text-sm">
        <span className="text-muted">Риск: </span><b className={RISK_TEXT[a.risk]}>{RISK_WORD[a.risk]}</b>
        <span className="text-muted"> · {a.reversible ? "можно отменить до выхода" : "необратимо после выполнения"}{a.expiresAt && pending ? ` · до ${fmtWhen(a.expiresAt)}` : ""}</span>
      </p>

      {pending && a.editable.includes("when") && (
        <label className="mt-3 flex items-center gap-2 text-sm">
          <span className="text-muted">Когда выйдет</span>
          <select className="input w-auto" value={when} onChange={(e) => setWhen(e.target.value)}>
            <option value="slot">В ближайший слот</option><option value="now">Сразу</option>
          </select>
        </label>
      )}

      {!pending && (
        <div className="mt-3 rounded-lg bg-stone px-3 py-2 text-sm" role="status">
          <p className="font-medium">{resultLine(a)}</p>
          {a.comment && <p className="text-muted">Комментарий: {a.comment}</p>}
          {a.status === "approved" && a.undoUntil && !a.executedAt && <p className="text-muted">Выполнится после {fmtWhen(a.undoUntil)}: пока можно отменить пакет.</p>}
          {a.execError && (
            <p className="mt-1 text-bad">Не выполнено: {a.execError}
              {owner && <button type="button" className="btn-ghost ml-2 min-h-[44px]" disabled={busy} onClick={() => call("retry", {}, "retried", "Не удалось повторить")}>Повторить</button>}
            </p>
          )}
        </div>
      )}

      {pending && !hideActions && (
        a.mine && !a.canDecide ? (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <p className="text-sm text-muted">Это ваш запрос: его решает другой человек.</p>
            <button type="button" className="btn-ghost min-h-[44px]" disabled={busy} onClick={() => call("cancel", {}, "cancelled", "Не удалось отозвать")}>Отозвать запрос</button>
          </div>
        ) : !a.canDecide && !a.stale ? (
          <p className="mt-4 text-sm text-muted">У вас нет права утвердить это (сумма выше лимита или нет права утверждения). Можно передать тому, кто вправе.</p>
        ) : (
          <>
            {rejecting && (
              <form className="mt-4 space-y-2" onSubmit={(e) => { e.preventDefault(); reject(); }}>
                <label className="label" htmlFor={`rej-${a.id}`}>Причина отказа (увидит автор)</label>
                <textarea id={`rej-${a.id}`} autoFocus rows={2} className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Например: цена не согласована" />
                <div className="flex gap-2"><button className="btn-danger min-h-[44px]" disabled={busy}>Отклонить</button><button type="button" className="btn-quiet min-h-[44px]" onClick={() => setRejecting(false)}>Назад</button></div>
              </form>
            )}
            {!rejecting && (
              <div className={clsx("mt-4 flex flex-wrap items-center gap-2", big && "flex-col items-stretch")}>
                {a.canDecide && <button type="button" className={clsx("btn-primary", big ? "min-h-[56px] text-base" : "min-h-[44px]")} disabled={busy || a.stale} onClick={approve}>{anyBad ? `${a.primary} всё равно` : a.primary}</button>}
                {a.entity && <Link href={a.entity.href} className={clsx("btn-ghost", big ? "min-h-[56px] text-base" : "min-h-[44px]")}>Открыть и править</Link>}
                <button type="button" className={clsx("btn-quiet", big ? "min-h-[52px]" : "min-h-[44px]")} disabled={busy} onClick={() => setRejecting(true)}>Отклонить</button>
                <Drop label="Отложить" big={big}>{(close) => (
                  <>
                    <MenuItem onClick={() => { close(); call("snooze", { preset: "tomorrow" }, "snoozed", "Не удалось отложить"); }}>До завтра 9:00</MenuItem>
                    <MenuItem onClick={() => { close(); call("snooze", { preset: "monday" }, "snoozed", "Не удалось отложить"); }}>До понедельника</MenuItem>
                    <div className="space-y-1 px-3 py-2"><label className="text-xs text-muted" htmlFor={`sn-${a.id}`}>Выбрать дату</label>
                      <input id={`sn-${a.id}`} type="datetime-local" className="input" value={custom} onChange={(e) => setCustom(e.target.value)} />
                      <button type="button" className="btn-ghost min-h-[44px] w-full" disabled={!custom} onClick={() => { const iso = rigaLocalToIso(custom); close(); if (iso) call("snooze", { until: iso }, "snoozed", "Не удалось отложить"); }}>Отложить до даты</button></div>
                  </>
                )}</Drop>
                <Drop label="Передать" big={big} onOpen={loadCands}>{(close) => (
                    cands === null ? <p className="px-3 py-2 text-sm text-muted">Загрузка…</p>
                      : cands.length === 0 ? <p className="max-w-[240px] px-3 py-2 text-sm text-muted">Больше некому: нужен сотрудник с правом утверждения. Добавьте его в «Люди».</p>
                        : cands.map((c) => <MenuItem key={c.id} onClick={() => { close(); call("handover", { userId: c.id }, "handed", "Не удалось передать"); }}>{c.name}</MenuItem>)
                  )}</Drop>
              </div>
            )}
          </>
        )
      )}
    </article>
    </>
  );
}
