import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { getSession } from "@/lib/auth";
import { can, type Action } from "@/lib/auth/can";
import { marketingScope } from "@/lib/marketing/scope";
import { EmptyState } from "@/components/ui/empty-state";
import { MarketingHeader } from "./header";

/**
 * Каркас будущего экрана (M0-3): флаг, право, переключатель бизнеса и пустое состояние. Содержимое появится в своём пакете (M1…M5).
 * Флаг выключен или права нет — редирект на «Обзор»; страница не читает данных.
 */
export async function MarketingStub({ searchParams, flag, perm, title, sub, empty, extra }: {
  searchParams: Promise<{ biz?: string }>; flag: string; perm: Action; title: string; sub?: ReactNode;
  empty: { title: string; text: ReactNode; action?: ReactNode }; extra?: ReactNode;
}) {
  const s = await getSession();
  if (!s) redirect("/login");
  if (s.features?.[flag] !== true || !can(s, perm)) redirect("/marketing");
  const sp = await searchParams;
  const ms = await marketingScope(s, sp.biz);
  return (
    <div className="page-wide">
      <MarketingHeader title={title} sub={sub} ms={ms} />
      {extra}
      <EmptyState type="first" title={empty.title} text={empty.text} action={empty.action} />
    </div>
  );
}
