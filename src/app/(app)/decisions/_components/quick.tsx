"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { api } from "@/lib/api-client";
import { Sheet } from "@/components/ui/sheet";
import { EmptyState } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui";
import { t } from "@/i18n";

type Item = { id: string; kind: string; title: string; body?: string; href: string; at: string };
const KIND: Record<string, string> = { get outbox() { return t("decisions.common.otpravitVruchnuyu"); }, get review() { return t("decisions.quick.proverit"); }, get mention() { return t("decisions.quick.upominanie"); }, get assignment() { return t("decisions.quick.naznachenie"); }, get info() { return t("decisions.quick.kSvedeniyu"); } };
const HINT_KEY = "gp.tgHintDismissed";

/**
 * Шапка: «✓ N» — быстрый просмотр «Ждут меня» в Sheet (SPEC §1.2). Плюс одноразовая подсказка «Привяжите Telegram»
 * для непривязанных (D-56), если бот подключён.
 */
export function DecisionsQuick() {
  const path = usePathname();
  const [n, setN] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Item[] | null>(null);
  const [hint, setHint] = useState(false);

  const refresh = useCallback(() => { api<{ n: number }>("/api/decisions/count").then((r) => setN(r.n)).catch(() => undefined); }, []);
  useEffect(() => { refresh(); }, [refresh, path]);
  useEffect(() => {
    if (typeof window === "undefined" || localStorage.getItem(HINT_KEY)) return;
    api<{ me: { telegramLinked: boolean; telegramConfigured: boolean } }>("/api/me")
      .then((r) => setHint(!r.me.telegramLinked && r.me.telegramConfigured)).catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!open) return;
    setItems(null);
    api<{ items: Item[] }>("/api/decisions?tab=mine&limit=12").then((r) => setItems(r.items)).catch(() => setItems([]));
  }, [open]);

  if (path.startsWith("/decisions") && !hint) return null;
  const dismiss = () => { localStorage.setItem(HINT_KEY, "1"); setHint(false); };
  return (
    <>
      {!path.startsWith("/decisions") && (
        <button type="button" onClick={() => setOpen(true)} className="btn-quiet hidden h-9 items-center gap-1.5 md:inline-flex" aria-label={t("decisions.quick.resheniyaZhdutVas", { n: n ?? 0 })} title={t("decisions.quick.resheniyaBystryyProsmotr")}>
          <Icon name="decide" className="h-4 w-4" /><span className="num text-sm font-semibold">{n ?? "…"}</span><span className="hidden text-small font-medium xl:inline">{t("decisions.common.zhdutMenya")}</span>
        </button>
      )}
      <Sheet open={open} onClose={() => setOpen(false)} size="md" title={t("decisions.common.zhdutMenya")} meta={n != null ? t("decisions.quick.t", { n }) : undefined} expandHref="/decisions"
        footer={<Link href="/decisions" onClick={() => setOpen(false)} className="btn-primary min-h-[44px] w-full">{t("decisions.quick.otkrytResheniya")}</Link>}>
        {items === null ? <EmptyState type="loading" bare rows={4} />
          : items.length === 0 ? <EmptyState type="done" bare title={t("decisions.common.vseResheno")} text={t("decisions.quick.novyhResheniyNet")} />
            : (
              <ul className="divide-y divide-line">
                {items.map((i) => (
                  <li key={i.id}>
                    <Link href={i.kind === "outbox" ? `/decisions?kind=outbox&task=${i.id.split(":")[1]}` : i.kind === "review" ? "/decisions" : i.href} onClick={() => setOpen(false)} className="flex min-h-[52px] items-start gap-3 px-1 py-2.5 hover:bg-stone">
                      <span className="mt-0.5 shrink-0 rounded-full bg-stone-2 px-2 py-0.5 text-micro font-semibold text-muted">{KIND[i.kind] ?? t("decisions.quick.reshenie2")}</span>
                      <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{i.title}</span>{i.body && <span className="block truncate text-xs text-muted">{i.body}</span>}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
      </Sheet>
      {hint && (
        <div role="status" className="fixed inset-x-3 z-fab rounded-xl border border-line bg-white p-3 shadow-pop sm:left-auto sm:right-6 sm:w-80" style={{ bottom: "calc(80px + env(safe-area-inset-bottom))" }}>
          <p className="text-sm font-semibold">{t("decisions.quick.privyazhiteTelegram")}</p>
          <p className="mt-0.5 text-sm text-muted">{t("decisions.quick.naznacheniyaIUpominaniyaBudut")}</p>
          <div className="mt-2 flex gap-2">
            <Link href="/settings/profile#telegram" onClick={dismiss} className="btn-primary min-h-[44px] flex-1">{t("decisions.quick.privyazat")}</Link>
            <button type="button" onClick={dismiss} className="btn-quiet min-h-[44px]">{t("decisions.quick.pozzhe")}</button>
          </div>
        </div>
      )}
    </>
  );
}
