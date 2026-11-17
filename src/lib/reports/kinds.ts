/**
 * Approval kind of package 6B: `month.close`. Decided by the owner only (`canDecide`: `finance.close`), never in a batch (risk high), never from Telegram
 * (no `telegramButtons`). The service is imported lazily (no cycle with the registry). The stale check: the set of failing checklist items changed
 * after the request → «Устарел», «Переделать» rebuilds the card.
 */
import type { KindSpec } from "@/lib/approvals/registry";

export const REPORT_KINDS: Record<string, KindSpec> = {
  "month.close": {
    label: "Закрытие месяца", primary: "Закрыть месяц", group: "Деньги",
    version: async (closeId) => {
      const { describeMonthClose } = await import("./close");
      return (await describeMonthClose(closeId))?.entityVersion ?? null;
    },
    async run(a) {
      const { closeMonthByApproval } = await import("./close");
      await closeMonthByApproval(a.id);
    },
  },
};
