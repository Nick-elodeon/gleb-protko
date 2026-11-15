"use client";
/** «ИИ и бюджет» (SPEC §3.16): статус ключа, полоса расхода (день/месяц/лимит, 80 % — предупреждение), «⏸ Пауза ИИ», агенты. */
import { useState, useTransition } from "react";
import Link from "next/link";
import clsx from "clsx";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toast";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import type { AiStatus } from "@/lib/ai/config";
import type { AgentRow, RecentRun } from "@/lib/ai/dashboard";
import { useStepUp } from "@/components/security/step-up";
import { saveKeyAction, clearKeyAction, setPauseAction, setBudgetAction, updateAgentAction, type SettingsResult } from "@/app/(app)/autopilot/ai/actions";

const eur = (cents: number) => {
  const v = cents / 100;
  if (cents > 0 && v < 0.01) return "<0,01 €";
  return `${v.toLocaleString("ru-RU", { minimumFractionDigits: v > 0 && v < 10 ? 2 : 0, maximumFractionDigits: 2 })} €`;
};
const fmtAt = (iso: string) => new Date(iso).toLocaleString("ru-RU", { timeZone: "Europe/Riga", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const STATUS: Record<string, [string, StatusTone]> = {
  succeeded: ["Готово", "done"], failed: ["Ошибка", "problem"], running: ["Идёт", "progress"], queued: ["В очереди", "progress"],
  manual_pending: ["Ждёт человека", "waiting"], manual_done: ["Сделано вручную", "done"], cancelled: ["Не запускался", "muted"],
};

export function AiBudgetBoard({ canEdit, status, keySetAt, agents, recent }: {
  canEdit: boolean; status: AiStatus; keySetAt: string | null; agents: AgentRow[]; recent: RecentRun[];
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [key, setKey] = useState("");
  const [limit, setLimit] = useState(String(status.monthlyCents / 100));
  const [open, setOpen] = useState<string | null>(null);

  const { guard, dialog: stepUpDialog } = useStepUp();
  function act(p: Promise<SettingsResult> | (() => Promise<SettingsResult>), after?: () => void) {
    start(async () => {
      // A function can be re-run after step-up (2FA code) — used for the key.
      const r = typeof p === "function" ? await guard(p, (x) => !x.ok && !!x.stepUp) : await p;
      if (r.ok) { toast.ok(r.message ?? "Сохранено"); after?.(); router.refresh(); } else toast.show({ text: r.error, tone: "bad" });
    });
  }

  const pct = Math.min(100, status.usedPercent);
  const barTone = status.usedPercent >= 100 ? "bg-bad" : status.usedPercent >= status.alertPercent ? "bg-warn" : "bg-ai";

  return (
    <div className="space-y-5">
      <section aria-label="Ключ" className="card space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-panel font-semibold text-ink">Ключ Anthropic</h2>
          {status.connected
            ? <StatusPill tone="done">Подключён</StatusPill>
            : <StatusPill tone="muted">Не подключён</StatusPill>}
          {status.paused && <StatusPill tone="waiting">ИИ на паузе</StatusPill>}
        </div>
        <p className="text-[14px] text-muted">
          {status.unreadable ? "Сохранённый ключ не читается (сменился секрет сервера) — введите его заново. "
            : status.connected ? (status.source === "settings"
              ? `Ключ …${status.hint ?? ""} хранится зашифрованным${keySetAt ? `, сохранён ${fmtAt(keySetAt)}` : ""}. Целиком его больше не видно никому.`
              : `Ключ …${status.hint ?? ""} задан в настройках сервера.`)
            : "Без ключа всё работает: шаги, которые мог бы сделать ИИ, приходят людям в «Решения» с готовой формой."}
        </p>
        {canEdit && (
          <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); act(() => saveKeyAction(key), () => setKey("")); }}>
            <label htmlFor="ai-key" className="sr-only">Новый ключ</label>
            <input id="ai-key" type="password" autoComplete="off" spellCheck={false} className="input max-w-[420px] flex-1" placeholder="sk-ant-…" value={key} onChange={(e) => setKey(e.target.value)} />
            <button type="submit" className="btn-primary min-h-[44px]" disabled={pending || key.trim().length < 12}>{status.source === "settings" ? "Заменить ключ" : "Сохранить ключ"}</button>
            {status.source === "settings" && <button type="button" className="btn-danger min-h-[44px]" disabled={pending} onClick={() => act(() => clearKeyAction())}>Удалить ключ</button>}
          </form>
        )}
        {stepUpDialog}
      </section>

      <section aria-label="Расход" className="card space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-panel font-semibold text-ink">Расход</h2>
          {canEdit && (
            <button type="button" className={clsx("ml-auto min-h-[44px]", status.paused ? "btn-primary" : "btn-ghost")} disabled={pending} onClick={() => act(setPauseAction(!status.paused))}>
              {status.paused ? "▶ Снять паузу ИИ" : "⏸ Пауза ИИ"}
            </button>
          )}
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-1 text-[15px]">
          <span>Сегодня: <b>{eur(status.spentTodayCents)}</b></span>
          <span>За месяц: <b>{eur(status.spentMonthCents)}</b> из {eur(status.monthlyCents)}</span>
          <span className={clsx(status.usedPercent >= status.alertPercent ? "text-bad" : "text-muted")}>{Math.round(status.usedPercent)} %</span>
        </div>
        <div role="progressbar" aria-label="Расход за месяц" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} className="h-2.5 w-full overflow-hidden rounded-full bg-surface-sunken">
          <div className={clsx("h-full rounded-full", barTone)} style={{ width: `${pct}%` }} />
        </div>
        {status.usedPercent >= 100
          ? <p className="text-[14px] text-bad">Лимит исчерпан: следующие шаги делают люди, пока вы не поднимете лимит или не начнётся новый месяц.</p>
          : status.usedPercent >= status.alertPercent
            ? <p className="text-[14px] text-warn">Израсходовано больше {status.alertPercent} % лимита.</p>
            : null}
        {canEdit && (
          <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); act(setBudgetAction(Number(limit.replace(",", ".")))); }}>
            <div>
              <label htmlFor="ai-limit" className="label">Лимит в месяц, €</label>
              <input id="ai-limit" inputMode="decimal" className="input w-[140px]" value={limit} onChange={(e) => setLimit(e.target.value)} />
            </div>
            <button type="submit" className="btn-ghost min-h-[44px]" disabled={pending}>Сохранить лимит</button>
          </form>
        )}
      </section>

      <section aria-label="Агенты">
        <h2 className="mb-2 text-[13px] font-medium uppercase tracking-wide text-muted">Агенты</h2>
        <ul className="divide-y divide-line rounded-panel border border-line bg-white">
          {agents.map((a) => {
            const reviewed = a.accepted + a.edited + a.rejected;
            return (
              <li key={a.key} className="px-4 py-3">
                <div className="flex flex-wrap items-center gap-3">
                  <div className="min-w-0 flex-1 basis-full md:basis-auto">
                    <p className="text-[15px] font-medium text-ink">{a.title} <span className="text-caption font-normal text-muted">· {a.model === "main" ? "основная модель" : "быстрая модель"}</span></p>
                    <p className="text-caption text-muted">{a.purpose}</p>
                    <p className="mt-1 text-caption text-muted">
                      За месяц: {eur(a.spentMonthCents)} · ИИ {a.aiRuns} · вручную {a.manualSteps}{a.failed ? ` · ошибок ${a.failed}` : ""}
                      {reviewed > 0 && ` · принято без правок ${a.accepted}, с правками ${a.edited}, отклонено ${a.rejected}`}
                    </p>
                  </div>
                  <StatusPill tone={a.enabled ? "done" : "muted"}>{a.enabled ? "Включён" : "Выключен"}</StatusPill>
                  {canEdit && <button type="button" className="btn-quiet min-h-[44px]" aria-expanded={open === a.key} onClick={() => setOpen(open === a.key ? null : a.key)}>Настроить</button>}
                </div>
                {canEdit && open === a.key && <AgentSettings a={a} pending={pending} onSave={(p) => act(updateAgentAction(a.key, p))} />}
              </li>
            );
          })}
        </ul>
      </section>

      <section aria-label="Последние запуски">
        <h2 className="mb-2 text-[13px] font-medium uppercase tracking-wide text-muted">Последние запуски</h2>
        {recent.length === 0 ? <p className="text-[14px] text-muted">Запусков ещё не было.</p> : (
          <ul className="divide-y divide-line rounded-panel border border-line bg-white">
            {recent.map((r) => {
              const [word, tone] = STATUS[r.status] ?? [r.status, "muted" as StatusTone];
              return (
                <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-[14px]">
                  <span className="shrink-0 text-muted md:w-[110px]">{fmtAt(r.at)}</span>
                  <span className="order-last min-w-0 basis-full md:order-none md:basis-auto md:flex-1">{r.agentTitle}{r.reason ? <span className="text-muted"> · {r.reason}</span> : r.error ? <span className="text-muted"> · {r.error}</span> : null}</span>
                  {r.costCents ? <span className="text-muted">{eur(r.costCents)}</span> : null}
                  <StatusPill tone={tone}>{word}</StatusPill>
                  {r.taskId && r.status === "manual_pending" && <Link href={`/autopilot/ai/step/${r.taskId}`} className="btn-quiet min-h-[44px]">Открыть шаг</Link>}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

function AgentSettings({ a, pending, onSave }: { a: AgentRow; pending: boolean; onSave: (p: { enabled?: boolean; model?: "fast" | "main"; monthlyEuros?: number | null; extraInstructions?: string | null }) => void }) {
  const [enabled, setEnabled] = useState(a.enabled);
  const [model, setModel] = useState(a.model);
  const [limit, setLimit] = useState(a.monthlyCents == null ? "" : String(a.monthlyCents / 100));
  const [extra, setExtra] = useState(a.extraInstructions ?? "");
  return (
    <form className="mt-3 grid gap-3 rounded-[10px] bg-surface-sunken/50 p-3 md:grid-cols-3" onSubmit={(e) => {
      e.preventDefault();
      onSave({ enabled, model, monthlyEuros: limit.trim() === "" ? null : Number(limit.replace(",", ".")), extraInstructions: extra });
    }}>
      <label className="flex min-h-[44px] items-center gap-2 text-[15px]"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Агент включён</label>
      <div>
        <label htmlFor={`m-${a.key}`} className="label">Модель</label>
        <select id={`m-${a.key}`} className="input" value={model} onChange={(e) => setModel(e.target.value as "fast" | "main")}>
          <option value="fast">Быстрая (дешевле)</option>
          <option value="main">Основная (умнее)</option>
        </select>
      </div>
      <div>
        <label htmlFor={`l-${a.key}`} className="label">Свой лимит в месяц, €</label>
        <input id={`l-${a.key}`} inputMode="decimal" className="input" placeholder="как общий" value={limit} onChange={(e) => setLimit(e.target.value)} />
      </div>
      <div className="md:col-span-3">
        <label htmlFor={`x-${a.key}`} className="label">Дополнительные указания</label>
        <textarea id={`x-${a.key}`} className="input min-h-[72px]" maxLength={1000} placeholder="Например: пиши короче, без восклицательных знаков" value={extra} onChange={(e) => setExtra(e.target.value)} />
      </div>
      <div className="md:col-span-3"><button type="submit" className="btn-primary min-h-[44px]" disabled={pending}>Сохранить</button></div>
    </form>
  );
}
