"use client";
import { PostButton } from "@/components/today/actions";
import { t } from "@/i18n";

/** «Подготовить напоминания (N)»: only PREPARES drafts in «Ждут вас → К отправке»; nothing is sent. */
export function PrepareRemindersButton({ n, className }: { n: number; className?: string }) {
  return (
    <PostButton url="/api/today/remind-debts" label={t("numbers.owedBlock.prepare", { n })} className={className}
      okText={(r: { created: number; skipped: number }) => (r.created ? t("numbers.owedBlock.prepared", { n: r.created }) : t("today.todayActions.segodnyaVseNapominaniyaUzhe"))} />
  );
}
