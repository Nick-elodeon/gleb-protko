"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { api } from "@/lib/api-client";
import { Sheet } from "@/components/ui/sheet";
import { EmptyState } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui";
import { t } from "@/i18n";
import { FEED_GROUP_ORDER, type FeedGroup } from "@/lib/decisions/groups";
import { groupTitle, waitingBreakdown } from "@/lib/decisions/waiting-text";
import { RowMarks } from "./items";

type Item = { id: string; kind: string; title: string; body?: string; href: string; at: string; group?: FeedGroup; count?: number; overdue?: boolean; dueAt?: string | null };
type Groups = Record<FeedGroup, number>;
const GROUP_TITLE: Record<FeedGroup, (n: number) => string> = { posts: (n) => groupTitle("posts", n), decisions: (n) => groupTitle("decisions", n), tasks: (n) => groupTitle("tasks", n), assignments: (n) => groupTitle("assignments", n) };
const KIND: Record<string, string> = { get outbox() { return t("decisions.common.otpravitVruchnuyu"); }, get review() { return t("decisions.quick.proverit"); }, get mention() { return t("decisions.quick.upominanie"); }, get assignment() { return t("decisions.quick.naznachenie"); }, get info() { return t("decisions.quick.kSvedeniyu"); } };
const HINT_KEY = "gp.tgHintDismissed";
/** Round 3: the tag says what the row is — «Пост» to approve, «Задача» for technical work, else the kind («Решение» only for a real decision). */
const tagOf = (i: Pick<Item, "kind" | "group">): string => i.group === "posts" ? t("decisions.quick.tagPost") : i.group === "tasks" ? t("decisions.quick.tagTask") : KIND[i.kind] ?? t("decisions.quick.reshenie2");
/** Round 7: the sheet's line under «Ждут вас» is what the number is made of («14 — 3 поста, 1 решение, 7 ваших задач»), never the title again. */
export const sheetMeta = (n: number | null, groups: Groups | null): string | undefined => {
  if (n == null) return undefined;
  const parts = groups ? waitingBreakdown(groups) : "";
  return parts ? `${n} — ${parts}` : undefined;
};
/** Round 7: Threads texts are approved in «Лента Threads» — one line that says how many and leads there. */
export function ThreadsLine({ n, onGo }: { n: number; onGo?: () => void }) {
  return <p className="mb-3 px-1 text-sm" data-testid="threads-waiting"><Link href="/content/threads" onClick={onGo} className="link font-medium">{t("decisions.waiting.threads", { n })}</Link></p>;
}
/** The row's group: the server sends it (groups.ts); an old payload without it is a decision. */
const groupOf = (i: Item): FeedGroup => i.group ?? "decisions";

/**
 * Шапка: «✓ N» — быстрый просмотр «Ждут меня» в Sheet (SPEC §1.2). Плюс одноразовая подсказка «Привяжите Telegram»
 * для непривязанных (D-56), если бот подключён.
 */
export function DecisionsQuick({ initialN }: { initialN?: number } = {}) {
  const path = usePathname();
  // round 6: the number comes from the server layout (navCounts → mineSummary): no empty «…» in the first paint
  const [n, setN] = useState<number | null>(initialN ?? null);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Item[] | null>(null);
  const [groups, setGroups] = useState<Groups | null>(null);
  const [hint, setHint] = useState(false);
  const [threads, setThreads] = useState(0);

  const refresh = useCallback(() => { api<{ n: number; groups?: Groups; threads?: number }>("/api/decisions/count").then((r) => { setN(r.n); if (r.groups) setGroups(r.groups); setThreads(r.threads ?? 0); }).catch(() => undefined); }, []);
  useEffect(() => { refresh(); }, [refresh, path]);
  useEffect(() => {
    if (typeof window === "undefined" || localStorage.getItem(HINT_KEY)) return;
    api<{ me: { telegramLinked: boolean; telegramConfigured: boolean } }>("/api/me")
      .then((r) => setHint(!r.me.telegramLinked && r.me.telegramConfigured)).catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!open) return;
    setItems(null);
    // the same rows as the number in the header (round 2): every row, grouped — posts to approve, other decisions, technical tasks
    api<{ items: Item[]; total: number; groups?: Groups }>("/api/decisions?tab=mine&limit=60").then((r) => { setItems(r.items); setN(r.total); if (r.groups) setGroups(r.groups); }).catch(() => setItems([]));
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
      <Sheet open={open} onClose={() => setOpen(false)} size="md" title={t("decisions.common.zhdutMenya")} meta={sheetMeta(n, groups)} expandHref="/decisions"
        footer={<Link href="/decisions" onClick={() => setOpen(false)} className="btn-primary min-h-[44px] w-full">{t("decisions.quick.otkrytResheniya")}</Link>}>
        {threads > 0 && <ThreadsLine n={threads} onGo={() => setOpen(false)} />}
        {items === null ? <EmptyState type="loading" bare rows={4} />
          : items.length === 0 ? <EmptyState type="done" bare title={t("decisions.common.vseResheno")} text={t("decisions.quick.novyhResheniyNet")} />
            : (
              <div className="space-y-4">{FEED_GROUP_ORDER.filter((g) => items.some((i) => groupOf(i) === g)).map((g) => (
              <section key={g} aria-label={GROUP_TITLE[g](groups?.[g] ?? items.filter((i) => groupOf(i) === g).length)} data-group={g}>
              <h3 className="px-1 pb-1 text-small font-semibold text-muted">{GROUP_TITLE[g](groups?.[g] ?? items.filter((i) => groupOf(i) === g).length)}</h3>
              <ul className="divide-y divide-line">
                {items.filter((i) => groupOf(i) === g).map((i) => (
                  <li key={i.id}>
                    <Link href={i.kind === "outbox" ? `/decisions?kind=outbox&task=${i.id.split(":")[1]}` : i.kind === "review" ? "/decisions" : i.href} onClick={() => setOpen(false)} className="flex min-h-[52px] items-start gap-3 px-1 py-2.5 hover:bg-stone">
                      <span className="mt-0.5 shrink-0 rounded-full bg-stone-2 px-2 py-0.5 text-micro font-semibold text-muted">{tagOf(i)}</span>
                      <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{i.title}<RowMarks count={i.count} overdue={i.overdue} dueAt={i.dueAt} /></span>{i.body && <span className="block truncate text-xs text-muted">{i.body}</span>}</span>
                    </Link>
                  </li>
                ))}
              </ul>
              </section>
              ))}</div>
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
