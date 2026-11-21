/**
 * Вид решения `consent.unsubscribe` (S14 + ИИ): «Похоже, клиент просит не писать — остановить автосообщения?».
 * «Да» — та же остановка автосообщений, что у правил (`stopByDecision`); «Нет» — ничего. Реестр решений импортирует этот файл,
 * сам файл реестр не импортирует (нет цикла); сервис отписки подключается лениво.
 */
import type { KindSpec } from "../approvals/registry";
import { t } from "@/i18n";

export const UNSUB_KIND = "consent.unsubscribe";

export const CONSENT_KINDS: Record<string, KindSpec> = {
  [UNSUB_KIND]: {
    get label() { return t("decisions.kindText.ostanovkaAvtosoobscheniy"); },
    get primary() { return t("decisions.kindText.ostanovitAvtosoobscheniya"); },
    get group() { return t("autopilot.autopilot.soobscheniyaKlientam"); },
    effect: "internal_reversible",
    telegramButtons: true,
    async run(a, ctx) {
      if (a.entityType !== "contact" || !a.entityId) return;
      const { stopByDecision } = await import("./unsubscribe");
      await stopByDecision(a.entityId, a.id, ctx.actorId, a.business);
    },
  },
};
