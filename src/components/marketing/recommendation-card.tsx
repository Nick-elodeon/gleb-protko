"use client";
/**
 * RecommendationCard (M3-7, `12` §2.8): compact and full view (`?open=<id>`). «Подготовить решение» exists in the DOM only when the card
 * may become a decision (enough data, fresh, flags on, rights); a stale / low-data card shows why instead. Two phases: the button opens
 * the confirmation with the final numbers (BeforeAfter for a budget), then the decision goes to «Решения» with an 8-second undo.
 */
import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api, errorMessage } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { Pill } from "@/components/ui";
import type { CardVM } from "@/lib/ads/actions/view";
import { BeforeAfter } from "./before-after";
import { RevertBar } from "./revert-bar";
import { ResultFollowUp } from "./result-follow-up";

export function RecommendationCard({ c, open = false, canAct, href }: { c: CardVM; open?: boolean; canAct: boolean; href: string }) {
  const router = useRouter(); const toast = useToast();
  const [phase, setPhase] = useState<"idle" | "confirm">("idle");
  const [budget, setBudget] = useState<{ cents: number; ok: boolean } | null>(c.budget ? { cents: c.budget.valueCents, ok: true } : null);
  const [busy, setBusy] = useState(false);
  const titleId = `card-${c.id}`;
  async function prepare() {
    if (busy) return; setBusy(true);
    try {
      const r = await api<{ approvalId: string }>(`/api/marketing/cards/${c.id}`, { method: "POST", body: { action: "prepare", budgetDailyCents: budget?.cents } });
      toast.undo("Решение отправлено на утверждение", async () => { await api(`/api/approvals/${r.approvalId}/cancel`, { method: "POST", body: {} }).catch(() => undefined); router.refresh(); });
      setPhase("idle"); router.refresh();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  }
  const rows: [string, string][] = c.kind === "pause" ? [["Статус", "Активно → Пауза"]] : c.budget ? [["Бюджет в день", `${(c.budget.currentCents / 100).toFixed(0)} € → ${((budget?.cents ?? c.budget.valueCents) / 100).toFixed(0)} €`]] : [];
  return (
    <article className="card p-4" aria-labelledby={titleId} data-card={c.id}>
      <header className="flex flex-wrap items-center gap-2 text-xs">
        {c.urgent && <Pill tone="bad">Срочно</Pill>}
        {c.sufficiency === "preliminary" && <Pill tone="warn">Мало данных</Pill>}
        {c.status === "prepared" && <Pill tone="neutral">Решение готовится</Pill>}
        {c.status === "applied" && <Pill tone="ok">Применено</Pill>}
      </header>
      <h3 id={titleId} className="mt-1 text-base font-semibold">{open ? c.title : <Link href={href} className="hover:underline">{c.title}</Link>}</h3>
      <p className="mt-1 text-sm">{c.explain ?? c.observation}</p>
      {c.explainMode === "ai" && <p className="text-xs text-muted">Текст сформулировал ИИ, числа подставлены из данных.</p>}
      {open && c.facts.length > 0 && (
        <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-sm">{c.facts.map((f) => <div key={f.label}><dt className="text-xs text-muted">{f.label}</dt><dd className="num font-semibold">{f.value}</dd></div>)}</dl>
      )}
      <p className="mt-2 text-sm"><span className="font-semibold">Что сделать:</span> {c.action}</p>
      {c.risk && <p className="text-xs text-muted">Риск: {c.risk}</p>}
      {c.applied && <div className="mt-3"><RevertBar actionId={c.applied.actionId} at={c.applied.at} by={c.applied.by} blocker={c.applied.revertBlocker} canAct={canAct} /></div>}
      {c.applied && <div className="mt-2"><ResultFollowUp verify={c.verify} /></div>}
      {c.status !== "applied" && c.status !== "prepared" && (
        <div className="mt-3">
          {c.blocker ? <p className="text-sm text-muted" data-testid="card-blocker">{c.blocker}</p> : canAct && (phase === "idle"
            ? <button type="button" className="btn-primary min-h-[44px]" onClick={() => setPhase("confirm")}>Подготовить решение</button>
            : (
              <div className="space-y-2 rounded-lg border border-line p-3" role="group" aria-label="Подтверждение решения">
                <BeforeAfter rows={rows} budget={c.budget} onBudgetChange={(cents, ok) => setBudget({ cents, ok })} notes={["Перед отправкой объект перечитаем: если он изменился, ничего не отправится.", "Утверждает другой человек: автор своё решение не утверждает."]} />
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="btn-primary min-h-[44px]" disabled={busy || (budget ? !budget.ok : false)} onClick={prepare}>Отправить на утверждение</button>
                  <button type="button" className="btn-ghost min-h-[44px]" onClick={() => setPhase("idle")}>Отмена</button>
                </div>
              </div>
            ))}
        </div>
      )}
      {c.approvalId && c.status === "prepared" && <p className="mt-2 text-sm"><Link className="underline" href={`/decisions?open=${c.approvalId}`}>Открыть решение</Link></p>}
    </article>
  );
}
