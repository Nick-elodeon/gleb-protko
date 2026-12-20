"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { api as request, errorMessage } from "@/lib/api-client";
import { DateInput } from "@/components/ui/date-input";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import { fmtDateTime } from "@/components/ui/datetime";
import { t, intlLocale } from "@/i18n";
import { useConfirm } from "@/components/ui/confirm";
import type { MigrationState, PlanStep, RouteStatus, StepStatus } from "@/lib/import/bitrix/migration";
import type { RunView } from "@/lib/import/bitrix/export";
import type { WebhookView } from "@/lib/import/bitrix/webhook";
import { BITRIX_KINDS } from "@/lib/import/bitrix/protocol";

type RunReply = { run: RunView | null; sinceDefault: string | null };

const day = (iso: string | null, weekday = false) => {
  if (!iso) return t("migration.plan.unset");
  const d = new Date(`${iso}T12:00:00Z`);
  return new Intl.DateTimeFormat(intlLocale(), { timeZone: "UTC", ...(weekday ? { weekday: "short" } : {}), day: "numeric", month: "short" }).format(d);
};
const num = (n: number) => n.toLocaleString(intlLocale());
const gb = (bytes: number) => (bytes / 1024 ** 3).toLocaleString(intlLocale(), { maximumFractionDigits: 1 });

const STEP_TONE: Record<StepStatus, StatusTone> = { done: "done", now: "progress", wait: "waiting", next: "muted", failed: "problem" };
const ROUTE_TONE: Record<RouteStatus, StatusTone> = { done: "done", day: "neutral", meta: "waiting", later: "muted" };

const ERR_CODES = new Set(["no_contact", "no_owner", "bad_item", "failed", "needs_session", "too_big", "scope", "no_url", "bad_file"]);
const errText = (code: string) => t(`migration.err.code.${ERR_CODES.has(code) ? code : "other"}`);
const kindLabel = (k: string) => (k === "files" ? t("orders.bitrix.kind.files") : t(`orders.bitrix.kind.${k}`));

export function MigrationView({ state, webhook: hook0, run: run0, sinceDefault, userName }: { state: MigrationState; webhook: WebhookView; run: RunView | null; sinceDefault: string | null; userName: string }) {
  const router = useRouter();
  const [hook, setHook] = useState(hook0);
  const [run, setRun] = useState<RunView | null>(run0);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const [since, setSince] = useState(sinceDefault ?? state.plan.startDay);
  const [withFiles, setWithFiles] = useState(true);
  const [peek, setPeek] = useState<{ contacts: number; deals: number } | null>(null);
  const [editPlan, setEditPlan] = useState(false);
  const [plan, setPlan] = useState(state.plan);
  const [ticks, setTicks] = useState(() => Object.fromEntries(state.checklist.map((c) => [c.id, c])));

  const active = run && (run.status === "queued" || run.status === "running");
  const poll = useCallback(async () => {
    try { const r = await request<RunReply>("/api/import/bitrix/export"); setRun(r.run); if (r.run && !["queued", "running"].includes(r.run.status)) router.refresh(); } catch { /* следующий опрос */ }
  }, [router]);
  useEffect(() => {
    if (!active) return;
    const id = setInterval(poll, 3000);
    return () => clearInterval(id);
  }, [active, poll]);

  const act = async (key: string, fn: () => Promise<void>) => {
    setBusy(key); setMsg(null);
    try { await fn(); } catch (e) { setMsg({ tone: "bad", text: errorMessage(e) }); } finally { setBusy(null); }
  };
  const hookCall = (body: Record<string, unknown>) => request<{ view?: WebhookView; ok?: boolean; message?: string }>("/api/import/bitrix/webhook", { method: "POST", body });
  const exportCall = (body: Record<string, unknown>) => request<{ run?: RunView; contacts?: number; deals?: number }>("/api/import/bitrix/export", { method: "POST", body });

  const connect = () => act("connect", async () => {
    const r = await hookCall({ action: "connect", url: url.trim() });
    setUrl(""); if (r.view) setHook(r.view);
    setMsg({ tone: "ok", text: t("migration.hook.saved") });
  });
  const check = () => act("check", async () => {
    const r = (await hookCall({ action: "check" })) as { ok: boolean; message: string; view: WebhookView };
    setHook(r.view); setMsg({ tone: r.ok ? "ok" : "bad", text: r.message });
  });
  const { ask, dialog: askDialog } = useConfirm();
  const disconnect = () => act("disconnect", async () => {
    if (!(await ask({ title: t("common.confirm.hookOff.title"), text: t("common.confirm.hookOff.text"), ok: t("common.confirm.hookOff.ok"), no: t("common.confirm.hookOff.no"), danger: true }))) return;
    await hookCall({ action: "disconnect" }); setHook({ ...hook, connected: false, masked: null, host: null, scopes: [], missing: [] });
  });
  const start = (mode: "full" | "delta") => act(`start-${mode}`, async () => {
    const r = await exportCall({ action: "start", mode, ...(mode === "delta" ? { since } : {}), withFiles });
    if (r.run) setRun(r.run);
  });
  const stop = () => run && act("cancel", async () => { const r = await exportCall({ action: "cancel", runId: run.id }); if (r.run) setRun(r.run); });
  const resume = () => run && act("resume", async () => { const r = await exportCall({ action: "resume", runId: run.id }); if (r.run) setRun(r.run); });
  const look = () => act("peek", async () => { const r = await exportCall({ action: "peek", since }); setPeek({ contacts: r.contacts ?? 0, deals: r.deals ?? 0 }); });
  const savePlan = () => act("plan", async () => {
    await request("/api/import/bitrix/plan", { method: "PUT", body: plan });
    setEditPlan(false); router.refresh();
  });
  const tick = (id: string, done: boolean) => act(`tick-${id}`, async () => {
    await request("/api/import/bitrix/checklist", { method: "PUT", body: { id, done } });
    setTicks((cur) => ({ ...cur, [id]: { ...cur[id], by: done ? "me" : null, byName: done ? userName : null, at: done ? new Date().toISOString() : null, auto: false } }));
  });

  const d = state.day;
  const waDay = day(state.plan.whatsappDay);
  const steps = state.steps;
  const m = state.moved;
  const stepStatus = (s: PlanStep) => (s.id === "meta" && s.status === "wait" ? t("migration.status.waitMeta") : t(`migration.status.${s.status}`));
  const lr = state.lastRun;
  const chat = state.moved.chats;

  return (
    <div className="space-y-5">
      {askDialog}
      <div className="flex flex-wrap items-center gap-2" data-migration-head>
        <p className="text-sm text-ink-2">{d ? (d.total ? t("migration.head.day", { day: d.day, total: d.total }) : t("migration.head.dayOpen", { day: d.day })) : t("migration.head.idle")} · {t("migration.head.readonly")}</p>
        <StatusPill tone={state.live.mail ? "done" : "waiting"}>{state.live.mail ? t("migration.chip.mailHere") : t("migration.chip.mailWait")}</StatusPill>
        <StatusPill tone={state.plan.whatsappDay ? "neutral" : "muted"}>{t("migration.chip.whatsapp", { date: waDay })}</StatusPill>
        <StatusPill tone={state.live.instagram && state.live.facebook ? "done" : "waiting"}>{state.live.instagram && state.live.facebook ? t("migration.chip.metaDone") : t("migration.chip.metaWait")}</StatusPill>
      </div>

      {msg && <div role={msg.tone === "bad" ? "alert" : "status"} className={clsx("rounded-lg px-4 py-3 text-sm", msg.tone === "bad" ? "bg-bad/10 text-bad-text" : "bg-ok/10 text-ok-text")}>{msg.text}</div>}

      <section className="card space-y-3 p-4" aria-labelledby="mg-plan-h" data-migration-plan>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="mg-plan-h" className="h2">{t("migration.plan.title")}</h2>
          {!editPlan && <button type="button" className="btn-quiet min-h-[44px]" onClick={() => setEditPlan(true)}>{t("migration.plan.edit")}</button>}
        </div>
        {editPlan && (
          <div className="grid gap-3 rounded-lg bg-surface-sunken p-3 sm:grid-cols-2" data-migration-plan-edit>
            {([["startDay", "migration.plan.start"], ["whatsappDay", "migration.plan.whatsapp"], ["finalDay", "migration.plan.final"], ["offDay", "migration.plan.off"]] as const).map(([k, label]) => (
              <label key={k} className="block text-sm"><span className="mb-1 block text-muted">{t(label)}</span>
                <DateInput value={plan[k]} onChange={(e) => setPlan((p) => ({ ...p, [k]: e.target.value }))} aria-label={t(label)} />
              </label>
            ))}
            <div className="flex items-center gap-2 sm:col-span-2">
              <button type="button" className="btn-primary min-h-[44px]" disabled={busy === "plan"} onClick={savePlan}>{t("migration.plan.save")}</button>
              <button type="button" className="btn-quiet min-h-[44px]" onClick={() => { setPlan(state.plan); setEditPlan(false); }}>{t("migration.plan.cancel")}</button>
            </div>
          </div>
        )}
        <ol className="divide-y divide-line">
          {steps.map((s) => (
            <li key={s.id} className="flex flex-wrap items-start gap-x-4 gap-y-1 py-3" data-step={s.id} data-status={s.status}>
              <span className="w-28 shrink-0 text-sm font-semibold num">{s.date ? (s.dateEnd ? `${day(s.date)} – ${day(s.dateEnd)}` : day(s.date, true)) : s.id === "mail" || s.id === "meta" ? "—" : t("migration.plan.unset")}</span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold">{t(`migration.step.${s.id}.title`)}</p>
                <p className="text-small text-muted">{t(`migration.step.${s.id}.text`)}</p>
              </div>
              <StatusPill tone={STEP_TONE[s.status]}>{stepStatus(s)}</StatusPill>
            </li>
          ))}
        </ol>
        {state.plan.offDay && <p className="text-small text-muted">{t("migration.plan.metaLate", { date: day(state.plan.offDay) })}</p>}
      </section>

      <section className="card space-y-3 p-4" aria-labelledby="mg-exp-h" data-migration-export>
        <h2 id="mg-exp-h" className="h2">{t("migration.export.title")}</h2>
        {!hook.connected ? (
          <div className="space-y-3">
            <ol className="list-decimal space-y-1 pl-5 text-sm">
              <li>{t("migration.hook.step1")}</li>
              <li>{t("migration.hook.step2")}</li>
              <li>{t("migration.hook.step3")}</li>
            </ol>
            <label className="block text-sm"><span className="mb-1 block text-muted">{t("migration.hook.label")}</span>
              <input type="password" autoComplete="off" spellCheck={false} className="input w-full" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…bitrix24.ru/rest/1/…" aria-label={t("migration.hook.label")} />
            </label>
            <button type="button" className="btn-primary min-h-[44px]" disabled={!url.trim() || busy === "connect"} onClick={connect}>{busy === "connect" ? t("migration.hook.checking") : t("migration.hook.connect")}</button>
            <p className="text-xs text-muted">{t("migration.hook.safety")}</p>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <span className="num break-all" data-hook-masked>{hook.masked}</span>
              <button type="button" className="btn-quiet min-h-[44px]" disabled={busy === "check"} onClick={check}>{t("migration.hook.check")}</button>
              <button type="button" className="btn-quiet min-h-[44px]" disabled={busy === "disconnect"} onClick={disconnect}>{t("migration.hook.disconnect")}</button>
            </div>
            {hook.missing.length > 0 && <p className="rounded-lg bg-warn/10 px-3 py-2 text-sm text-warn-text">{t("migration.hook.missing", { list: hook.missing.join(", ") })}</p>}
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-2 rounded-lg border border-line p-3">
                <p className="text-sm font-semibold">{t("migration.export.full")}</p>
                <p className="text-small text-muted">{t("migration.export.fullHint")}</p>
                <button type="button" className="btn-primary min-h-[44px]" disabled={!!active || busy === "start-full"} onClick={() => start("full")}>{t("migration.export.fullBtn")}</button>
              </div>
              <div className="space-y-2 rounded-lg border border-line p-3">
                <p className="text-sm font-semibold">{t("migration.export.delta")}</p>
                <label className="flex flex-wrap items-center gap-2 text-sm"><span className="text-muted">{t("migration.export.since")}</span>
                  <DateInput value={since} onChange={(e) => { setSince(e.target.value); setPeek(null); }} aria-label={t("migration.export.since")} />
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" className="btn-primary min-h-[44px]" disabled={!!active || !since || busy === "start-delta"} onClick={() => start("delta")}>{t("migration.export.deltaBtn", { date: since ? day(since) : "…" })}</button>
                  <button type="button" className="btn-quiet min-h-[44px]" disabled={!since || busy === "peek"} onClick={look}>{t("migration.export.peek")}</button>
                </div>
                {peek && <p className="text-small text-ink-2" data-peek>{t("migration.export.peekResult", { contacts: peek.contacts, deals: peek.deals })}</p>}
              </div>
            </div>
            <label className="flex min-h-[44px] items-center gap-2 text-sm"><input type="checkbox" checked={withFiles} onChange={(e) => setWithFiles(e.target.checked)} />{t("migration.export.withFiles")}</label>
          </div>
        )}

        {run && (
          <div className="space-y-2 border-t border-line pt-3" data-migration-run data-run-status={run.status}>
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <StatusPill tone={run.status === "done" ? "done" : run.status === "failed" ? "problem" : run.status === "cancelled" ? "muted" : "progress"}>{t(`migration.run.${run.status}`)}</StatusPill>
              <span className="text-muted">{run.mode === "delta" ? t("migration.run.delta", { date: day(run.sinceDay) }) : t("migration.run.full")} · {fmtDateTime(run.createdAt, { year: true })}</span>
              {active && <span className="num text-muted">{t("migration.run.step", { n: Math.min(run.step + 1, run.steps), total: run.steps })}</span>}
              {active && !run.cancelRequested && !run.stale && <button type="button" className="btn-quiet min-h-[44px]" disabled={busy === "cancel"} onClick={stop}>{t("migration.run.stop")}</button>}
              {active && run.cancelRequested && <span className="text-muted">{t("migration.run.stopping")}</span>}
              {run.stale && <button type="button" className="btn-primary min-h-[44px]" disabled={busy === "resume"} onClick={resume}>{t("migration.run.resume")}</button>}
            </div>
            {run.stale && <p className="text-small text-muted">{t("migration.run.staleHint")}</p>}
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-muted"><th className="py-1 font-normal">{t("orders.bitrix.page.what")}</th><th className="py-1 text-right font-normal">{t("orders.bitrix.page.received")}</th><th className="py-1 text-right font-normal">{t("orders.bitrix.page.saved")}</th><th className="py-1 text-right font-normal">{t("orders.bitrix.page.failed")}</th></tr></thead>
              <tbody className="divide-y divide-line">
                {[...BITRIX_KINDS, "files" as const].filter((k) => run.counts[k]).map((k) => { const c = run.counts[k]; return (
                  <tr key={k} data-kind={k}><td className="py-1.5">{kindLabel(k)}</td>
                    <td className="num py-1.5 text-right">{num(c.received)}{c.total ? ` / ${num(c.total)}` : ""}</td>
                    <td className="num py-1.5 text-right">{num(c.saved + c.skipped)}</td>
                    <td className={clsx("num py-1.5 text-right", c.failed && "font-semibold text-bad-text")}>{num(c.failed)}</td></tr>
                ); })}
              </tbody>
            </table>
            {Object.entries(run.stepErrors).map(([k, text]) => <p key={k} className="rounded-lg bg-warn/10 px-3 py-2 text-sm text-warn-text">{kindLabel(k)}: {text}</p>)}
            {run.errors.length > 0 && (
              <details>
                <summary className="min-h-[44px] cursor-pointer py-2 text-sm font-semibold">{t("orders.bitrix.page.errors", { n: run.errors.length })}</summary>
                <ul className="space-y-1 text-sm">{run.errors.slice(0, 50).map((e, i) => <li key={i}>{kindLabel(e.kind)}{e.id ? ` №${e.id}` : ""}: {e.detail ?? errText(e.code)}</li>)}</ul>
              </details>
            )}
          </div>
        )}
        <p className="text-xs"><Link href="/settings/import/bitrix" className="text-muted hover:text-primary hover:underline">{t("migration.export.bridge")}</Link></p>
      </section>

      <section className="card space-y-3 p-4" aria-labelledby="mg-routes-h" data-migration-routes>
        <div>
          <h2 id="mg-routes-h" className="h2">{t("migration.routes.title")}</h2>
          <p className="text-small text-muted">{t("migration.routes.sub")}</p>
        </div>
        <ul className="divide-y divide-line">
          {state.routes.map((r) => (
            <li key={r.id} className="grid gap-x-4 gap-y-1 py-3 sm:grid-cols-[1fr_1fr_auto] sm:items-center" data-route={r.id} data-status={r.status}>
              <div className="min-w-0"><p className="text-sm font-semibold">{t(`migration.route.${r.id}.from`)}</p><p className="text-small text-muted">{t(`migration.route.${r.id}.fromNote`)}</p></div>
              <div className="min-w-0"><p className="text-sm">{t(`migration.route.${r.id}.to`)}</p><p className="text-small text-muted">{r.id === "whatsapp" ? t("migration.route.whatsapp.when", { date: waDay }) : (r.id === "form" || r.id === "widget") && r.status !== "done" ? "" : t(`migration.route.${r.id}.toNote`)}</p></div>
              <StatusPill tone={ROUTE_TONE[r.status]}>{t(`migration.route.status.${r.status}`)}</StatusPill>
            </li>
          ))}
        </ul>
        <p className="text-small text-muted">{t("migration.routes.qrNote")}</p>
      </section>

      <section className="card space-y-3 p-4" aria-labelledby="mg-moved-h" data-migration-moved>
        <h2 id="mg-moved-h" className="h2">{t("migration.moved.title")}</h2>
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
          {([["contacts", num(m.contacts)], ["companies", num(m.companies)], ["deals", num(m.deals)], ["chats", num(chat)], ["files", num(m.files)], ["notes", num(m.notes)]] as const).map(([k, v]) => (
            <div key={k}><dd className="num text-xl font-semibold">{v}</dd><dt className="text-small text-muted">{t(`migration.moved.${k}`)}{k === "files" && m.fileBytes > 0 ? ` · ${t("migration.moved.gb", { n: gb(m.fileBytes) })}` : ""}{k === "deals" && m.stages > 0 ? ` · ${t("migration.moved.stages", { n: m.stages })}` : ""}</dt></div>
          ))}
        </dl>
        {peek && <p className="text-small text-ink-2">{t("migration.moved.new", { contacts: peek.contacts, deals: peek.deals })}</p>}
        <p className="text-xs text-muted">{state.lastExportAt ? t("migration.moved.last", { date: fmtDateTime(state.lastExportAt, { year: true }) }) : lr ? t("migration.moved.lastRun", { status: t(`migration.run.${lr.status}`), date: fmtDateTime(lr.at, { year: true }) }) : t("migration.moved.none")}</p>
        <Link href="/settings/import/bitrix" className="btn-quiet inline-flex min-h-[44px]">{t("migration.moved.report")}</Link>
      </section>

      <section className="card space-y-3 p-4" aria-labelledby="mg-wa-h" data-migration-checklist>
        <div>
          <h2 id="mg-wa-h" className="h2">{state.plan.whatsappDay ? t("migration.check.title", { date: day(state.plan.whatsappDay, true) }) : t("migration.check.titleNoDate")}</h2>
          <p className="text-small text-muted">{t("migration.check.sub")}</p>
        </div>
        <ul className="divide-y divide-line">
          {state.checklist.map((c) => { const k = ticks[c.id]; const done = !!k.at; return (
            <li key={c.id} className="flex items-start gap-3 py-2.5" data-check={c.id} data-done={done ? "1" : "0"}>
              <label className="flex min-h-[44px] flex-1 cursor-pointer items-start gap-3 text-sm">
                <input type="checkbox" className="mt-1 h-5 w-5 shrink-0" checked={done} disabled={busy === `tick-${c.id}`} onChange={(e) => tick(c.id, e.target.checked)} aria-label={t(`migration.check.${c.id}`)} />
                <span className="min-w-0"><span className={clsx(done && "text-muted line-through")}>{t(`migration.check.${c.id}`)}</span>
                  {done && <span className="block text-xs text-muted">{k.byName ? t("migration.check.doneBy", { who: k.byName, at: fmtDateTime(k.at, { year: false }) }) : k.auto ? t("migration.check.doneAuto", { at: fmtDateTime(k.at, { year: false }) }) : t("migration.check.doneAt", { at: fmtDateTime(k.at, { year: false }) })}</span>}
                </span>
              </label>
            </li>
          ); })}
        </ul>
      </section>

      <section className="card space-y-2 p-4" aria-labelledby="mg-back-h" data-migration-rollback>
        <h2 id="mg-back-h" className="h2">{t("migration.rollback.title")}</h2>
        <ul className="list-disc space-y-1 pl-5 text-sm">
          <li>{t("migration.rollback.wa")}</li>
          <li>{t("migration.rollback.archive")}</li>
          <li>{t("migration.rollback.mail")}</li>
        </ul>
      </section>

      <section className="card space-y-3 p-4" aria-labelledby="mg-need-h" data-migration-needs>
        <h2 id="mg-need-h" className="h2">{t("migration.needs.title")}</h2>
        <ul className="divide-y divide-line">
          {([["meta", "/settings/integrations"], ["gmail", "/settings/integrations"], ["polarMail", "/settings/integrations"], ["phones", ""]] as const).map(([k, href]) => (
            <li key={k} className="flex flex-wrap items-center gap-3 py-2.5">
              <div className="min-w-0 flex-1"><p className="text-sm font-semibold">{t(`migration.needs.${k}`)}</p><p className="text-small text-muted">{k === "phones" ? t("migration.needs.phonesHint") : t(`migration.needs.${k}Hint`)}</p></div>
              {href ? <Link href={href} className="btn-quiet inline-flex min-h-[44px]">{t(`migration.needs.${k}Btn`)}</Link> : <span className="text-small text-muted">{state.plan.whatsappDay ? waDay : ""}</span>}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
