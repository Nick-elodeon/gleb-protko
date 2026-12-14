/** Round 4: «Для кого» in plain words — «новые» · «сравнивают» · «готовы купить» (plan-list.ts `audienceOf` groups the funnel stages). */
import { t } from "@/i18n";
import type { Audience } from "@/lib/content/plan-list";

export const audienceLabel = (a: Audience): string => (a === "new" ? t("content.audience.new") : a === "compare" ? t("content.audience.compare") : t("content.audience.ready"));
