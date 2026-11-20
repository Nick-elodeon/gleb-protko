import Link from "next/link";
import type { ReactNode } from "react";
import { Icon } from "../ui";

/**
 * Честная плашка «канал не подключён»: что это даёт, что делать вручную, куда идти в настройки.
 * `{ what, manualAction, href }` — единый контракт для всех пакетов.
 */
export function NotConnected({ what, manualAction, href = "/settings#integrations", hrefLabel = "Открыть настройки", children }: {
  what: string; manualAction: string; href?: string; hrefLabel?: string; children?: ReactNode;
}) {
  return (
    <div role="status" className="flex gap-3 rounded-xl border border-warn/30 bg-warn/[0.06] p-4 text-sm">
      <Icon name="alert" className="mt-0.5 h-5 w-5 shrink-0 text-warn-text" />
      <div className="min-w-0 space-y-1">
        <p className="font-semibold text-ink">{what}: не подключено</p>
        <p className="text-ink-2">Пока вы можете работать вручную: {manualAction}</p>
        {children}
        <Link href={href} className="inline-flex items-center gap-1 pt-1 font-semibold text-primary hover:underline">{hrefLabel}<Icon name="chevron" className="h-3.5 w-3.5" /></Link>
      </div>
    </div>
  );
}
