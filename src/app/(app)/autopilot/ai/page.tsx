import Link from "next/link";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { aiStatus } from "@/lib/ai";
import { aiDashboard } from "@/lib/ai/dashboard";
import { getAiConfig } from "@/lib/ai/config";
import { AiBudgetBoard } from "@/components/ai/budget-board";

export const dynamic = "force-dynamic";

/** «Автопилот → ИИ и бюджет» (SPEC §3.16, волна 3): ключ, расход, пауза, агенты и качество. */
export default async function AiBudgetPage() {
  const [session, status, dash, cfg] = await Promise.all([getSession(), aiStatus(), aiDashboard(), getAiConfig()]);
  const canEdit = !!session && can(session, "ai.settings");
  return (
    <div className="page-wide space-y-5">
      <header><h1 className="h1">Автопилот</h1><p className="sub mt-1">Что система делает за вас, кто это разрешил и как это остановить.</p></header>
      <nav aria-label="Разделы" className="flex gap-1 overflow-x-auto border-b border-line">
        <Link href="/autopilot" className="min-h-[44px] whitespace-nowrap border-b-2 border-transparent px-4 py-2.5 text-[15px] text-muted hover:text-ink">Процессы</Link>
        <Link href="/autopilot?tab=journal" className="min-h-[44px] whitespace-nowrap border-b-2 border-transparent px-4 py-2.5 text-[15px] text-muted hover:text-ink">Журнал</Link>
        <span aria-current="page" className="min-h-[44px] whitespace-nowrap border-b-2 border-ink px-4 py-2.5 text-[15px] font-medium text-ink">ИИ и бюджет</span>
      </nav>
      <AiBudgetBoard
        canEdit={canEdit}
        status={status}
        keySetAt={cfg.keySetAt ? cfg.keySetAt.toISOString() : null}
        agents={dash.agents}
        recent={dash.recent}
      />
    </div>
  );
}
