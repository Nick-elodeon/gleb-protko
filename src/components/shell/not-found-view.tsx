import Link from "next/link";
import { EmptyState } from "@/components/ui/empty-state";
import { t } from "@/i18n";

/**
 * «Такой страницы нет» (root `not-found.tsx` and the one inside the panel shell). A SERVER module on purpose: the copy used to be imported from the
 * client module `error-view.tsx`, and a server component reading a client module's object gets a reference, not the strings — live 21.11 the page
 * showed the default «Пока пусто» and a black button with no label.
 */
export function NotFoundView({ className }: { className?: string }) {
  return (
    <EmptyState kind="first" title={t("shell.errorView.takoyStranicyNet")} text={t("shell.errorView.ssylkaUstarelaIliAdres")} className={className}
      action={<Link href="/" className="btn-primary min-h-[44px] focus-visible:ring-2 focus-visible:ring-ink" data-testid="not-found-home">{t("shell.errorView.naGlavnuyu")}</Link>}
      link={<Link href="/more" className="link">{t("shell.errorView.vseRazdely")}</Link>} />
  );
}
