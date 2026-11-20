import clsx from "clsx";
import { t } from "@/i18n";

/** Метка «Авто» у сущности, созданной автоматикой (задача, сообщение, запись журнала). Не цвет-only: есть текст. */
export function AutoBadge({ title = t("autopilot.autoBadge.sozdanoAvtomaticheski"), className }: { title?: string; className?: string }) {
  return (
    <span title={title} className={clsx("chip bg-surface-sunken text-ink-2", className)} data-auto-badge>
      <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-ink-2" />{t("autopilot.autoBadge.avto")}
    </span>
  );
}
