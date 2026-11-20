"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";
import { Icon } from "@/components/ui";
import { fmtWhen } from "./format";
import { t } from "@/i18n";

export type FailureRowItem = { id: string; title: string; body: string; at: string; href: string; retry: boolean; source: string };

/** «Сбои автоматики» (owner only): what did not run, why, and the way out. */
export function FailureRow({ it }: { it: FailureRowItem }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const act = (action: "retry" | "ack") => run(async () => {
    try { const r = await api<{ message?: string }>("/api/approvals/failures", { method: "POST", body: { id: it.id.replace(/^failure:/, ""), action } }); toast.ok(r.message ?? t("decisions.common.gotovo")); router.refresh(); }
    catch (e) { toast.error(e, t("decisions.common.nePoluchilos")); }
  });
  return (
    <li className="space-y-1 px-4 py-3">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <Icon name="alert" className="mt-0.5 h-5 w-5 shrink-0 text-bad-text" />
        <div className="min-w-0 flex-1">
          <p className="font-medium">{it.title}</p>
          {it.body && <p className="line-clamp-2 text-sm text-ink-2">{it.body}</p>}
          <p className="text-xs text-muted">{fmtWhen(it.at)}</p>
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          {it.retry && <button type="button" className="btn-primary min-h-[44px] flex-1 sm:flex-none" disabled={busy} onClick={() => act("retry")}>{t("common.common.povtorit")}</button>}
          <Link href={it.href} className="btn-ghost min-h-[44px] flex-1 sm:flex-none">{t("common.common.otkryt")}</Link>
          {it.source === "event" && <button type="button" className="btn-quiet min-h-[44px] flex-1 sm:flex-none" disabled={busy} onClick={() => act("ack")}>{t("decisions.failures.videl")}</button>}
        </div>
      </div>
    </li>
  );
}
