"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { api, ApiError } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";
import { t } from "@/i18n";

export type HandoffProps = {
  /** Решение «Сделайте сами» из ленты (карточка уходит исполнителю). */
  approvalId?: string;
  /** Без решения (плашка сбоя): о чём задача и что сделать. */
  title?: string; instruction?: string; href?: string; business?: "polar" | "homestory" | null;
  /** Стабильный ключ: повторное нажатие не создаёт вторую задачу. */
  hkey?: string;
  label?: string; className?: string;
  /** После успеха (убрать карточку из списка). */
  onDone?: () => void;
};

/**
 * «Передать исполнителю» одним нажатием: задача исполнителю с инструкцией (`POST /api/tasks/handoff`). Один компонент для ленты «Сегодня»,
 * рекламы и плашки сбоя. Исполнитель не назначен: говорим, куда пойти, и даём ссылку на «Команду».
 */
export function HandoffButton({ approvalId, title, instruction, href, business, hkey, label = t("tasks.handoffButton.peredatIspolnitelyu"), className = "btn-quiet min-h-[44px] px-3 py-1 text-small focus-visible:ring-2 focus-visible:ring-ink", onDone }: HandoffProps) {
  const toast = useToast();
  const router = useRouter();
  const { busy, run } = useSubmit();
  const [noExecutor, setNoExecutor] = useState(false);
  const go = () => run(async () => {
    try {
      const r = await api<{ message: string }>("/api/tasks/handoff", { method: "POST", body: { approvalId, title, instruction, href, business, key: hkey } });
      toast.ok(r.message); setNoExecutor(false); onDone?.(); router.refresh();
    } catch (e) {
      if (e instanceof ApiError && /не назначен/.test(e.message)) setNoExecutor(true);
      toast.error(e, t("tasks.handoffButton.neUdalosPeredat"));
    }
  });
  return (
    <>
      <button type="button" className={className} disabled={busy} onClick={go}>{busy ? t("tasks.handoffButton.peredayu") : label}</button>
      {noExecutor && <Link href="/settings/team" className="link min-h-[44px] text-small">{t("tasks.handoffButton.vybratIspolnitelya")}</Link>}
    </>
  );
}
