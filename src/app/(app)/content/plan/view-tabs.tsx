"use client";
import { useEffect } from "react";
import Link from "next/link";
import clsx from "clsx";
import { t } from "@/i18n";
import { PLAN_VIEWS, planViewCookie, planViewHref, type PlanView } from "@/lib/content/wp4/plan-view";

const LABEL: Record<PlanView, () => string> = { ideas: () => t("content.wp4.view.ideas"), calendar: () => t("content.wp4.view.calendar"), list: () => t("content.wp4.view.list") };

/** P1-14: the one row of views of «План». The shown view is remembered (cookie), so «Контент» and the «План» tab reopen it. */
export function PlanViewTabs({ current }: { current: PlanView }) {
  useEffect(() => { try { document.cookie = planViewCookie(current); } catch { /* cookies blocked: the default view opens next time */ } }, [current]);
  return (
    <nav aria-label={t("content.wp4.view.label")} className="flex gap-1 overflow-x-auto" data-testid="plan-views">
      {PLAN_VIEWS.map((v) => (
        <Link key={v} href={planViewHref(v)} prefetch={false} aria-current={v === current ? "page" : undefined} data-view={v}
          className={clsx("chip-btn chip min-h-[40px] shrink-0 border px-3 py-1.5", v === current ? "border-primary bg-primary text-white" : "border-line bg-white")}>{LABEL[v]()}</Link>
      ))}
    </nav>
  );
}
