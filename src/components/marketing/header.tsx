import type { ReactNode } from "react";
import { PageHeader } from "@/components/ui";
import type { MarketingScope } from "@/lib/marketing/scope";
import { BusinessSwitch } from "./business-switch";

/** Первая строка каждой страницы «Маркетинга»: переключатель бизнеса (если их несколько) и заголовок. Сервер даёт сегменты, права не здесь. */
export function MarketingHeader({ title, sub, actions, ms }: { title: string; sub?: ReactNode; actions?: ReactNode; ms: MarketingScope }) {
  const single = ms.options.length === 0 && ms.biz.length === 1 ? ms.biz[0] : undefined;
  return (
    <div data-biz={ms.scope}>
      <BusinessSwitch scope={ms.scope} options={ms.options} single={single} />
      <PageHeader title={title} sub={sub} actions={actions} />
    </div>
  );
}
