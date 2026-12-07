import { t } from "@/i18n";
import type { LockReason } from "@/lib/content/d/calendar-move";

/** Why a card does not move (literal keys: the i18n check sees them). */
export function lockText(r: LockReason): string {
  switch (r) {
    case "published": return t("content.planCal.lock_published");
    case "publishing": return t("content.planCal.lock_publishing");
    case "live_no_rights": return t("content.planCal.lock_live_no_rights");
    case "idea_has_post": return t("content.planCal.lock_idea_has_post");
    case "idea_done": return t("content.planCal.lock_idea_done");
    case "threads": return t("content.planCal.lock_threads");
    default: return t("content.planCal.lock_no_rights");
  }
}
