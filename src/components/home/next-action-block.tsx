import Link from "next/link";
import { Icon } from "@/components/ui";
import { t } from "@/i18n";
import type { NextAction } from "@/lib/home/next-action";

/** «Сделать сейчас»: один крупный блок и одна главная кнопка на экране. Данные уже выбраны `pickNextAction` из реальной ленты «Ждут вас». */
export function NextActionBlock({ action }: { action: NextAction }) {
  const video = action.kind === "video";
  return (
    <section aria-labelledby="next-action-h" data-testid="next-action" className="card space-y-3 border-primary/40 bg-primary/5 p-4">
      <h2 id="next-action-h" className="sub">{t("today.next.title")}</h2>
      <div className="flex items-center gap-3">
        {video && <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-primary text-white"><Icon name="reel" className="h-6 w-6" /></span>}
        <div className="min-w-0 flex-1">
          <p className="text-h font-semibold text-ink">{video ? t("today.next.videoTitle") : action.title}</p>
          {video && <p className="text-body text-muted">{t("today.next.videoText")}</p>}
        </div>
      </div>
      <Link href={action.href} className="btn-primary min-h-[56px] w-full text-h">{video ? t("today.next.videoOpen") : t(action.labelKey)}</Link>
      {action.more > 0 && <Link href="/decisions" className="link block min-h-11 text-small">{t("today.next.more", { n: action.more })}</Link>}
    </section>
  );
}
