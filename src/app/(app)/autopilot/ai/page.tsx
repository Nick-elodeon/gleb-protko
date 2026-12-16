import Link from "next/link";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { aiStatus } from "@/lib/ai";
import { aiDashboard } from "@/lib/ai/dashboard";
import { getAiConfig } from "@/lib/ai/config";
import { AiBudgetBoard } from "@/components/ai/budget-board";
import { sttStatus } from "@/lib/stt-config";
import { t } from "@/i18n";
import { initLocale } from "@/i18n/server";

export const dynamic = "force-dynamic";

/** «Автопилот → ИИ и бюджет» (SPEC §3.16, волна 3): ключ, расход, пауза, агенты и качество. */
export default async function AiBudgetPage() {
  await initLocale(); // язык пользователя для t(): при переходе между страницами раскладка не перерисовывается
  const [session, status, dash, cfg, stt] = await Promise.all([getSession(), aiStatus(), aiDashboard(), getAiConfig(), sttStatus()]);
  const canEdit = !!session && can(session, "ai.settings");
  return (
    <div className="page-wide space-y-5">
      <header><h1 className="h1">{t("common.common.avtopilot")}</h1><p className="sub mt-1">{t("autopilot.common.chtoSistemaDelaetZa")}</p></header>
      <nav aria-label={t("common.common.razdely")} className="flex gap-1 overflow-x-auto border-b border-line">
        <Link href="/autopilot" className="min-h-[44px] whitespace-nowrap border-b-2 border-transparent px-4 py-2.5 text-body text-muted hover:text-ink">{t("autopilot.common.processy")}</Link>
        <Link href="/autopilot?tab=journal" className="min-h-[44px] whitespace-nowrap border-b-2 border-transparent px-4 py-2.5 text-body text-muted hover:text-ink">{t("common.common.zhurnal")}</Link>
        <span aria-current="page" className="min-h-[44px] whitespace-nowrap border-b-2 border-ink px-4 py-2.5 text-body font-medium text-ink">{t("autopilot.common.iiIByudzhet")}</span>
      </nav>
      <AiBudgetBoard
        canEdit={canEdit}
        status={status}
        keySetAt={cfg.keySetAt ? cfg.keySetAt.toISOString() : null}
        agents={dash.agents}
        recent={dash.recent}
        stt={stt}
      />
    </div>
  );
}
