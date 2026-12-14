"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { api } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";
import { Icon } from "@/components/ui";
import { t, intlLocale } from "@/i18n";

export type RowItem = {
  id: string; kind: string; title: string; body?: string; at: string; href: string; actorName?: string | null;
  notificationId?: string; taskId?: string; actions?: { key: string; label: string }[]; resolvedAt?: string | null; overdue?: boolean;
  /** Round 7: identical rows folded into this one («×3»); the due time of the task behind it. */
  count?: number; dueAt?: string | null;
};

const dayShort = (iso: string) => new Intl.DateTimeFormat(intlLocale(), { timeZone: "Europe/Riga", day: "numeric", month: "short" }).format(new Date(iso)).replace(/\.$/u, "");
/** «×3» of folded rows and «просрочено с 3 дек» of an overdue task: the marks a row of «Ждут вас» carries next to its title. */
export function RowMarks({ count, overdue, dueAt }: { count?: number; overdue?: boolean; dueAt?: string | null }) {
  return <>
    {count && count > 1 ? <span className="ml-2 inline-block rounded-full bg-stone-2 px-2 py-0.5 align-middle text-micro font-semibold text-ink-2" data-testid="row-times" aria-label={t("decisions.items.timesAria", { n: count })}>{t("decisions.items.times", { n: count })}</span> : null}
    {overdue && dueAt ? <span className="ml-2 inline-block rounded-full bg-bad/10 px-2 py-0.5 align-middle text-micro font-semibold text-bad-text" data-testid="row-overdue">{t("decisions.items.overdueSince", { date: dayShort(dueAt) })}</span> : null}
  </>;
}

const ago = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (m < 1) return t("decisions.items.tolkoChto");
  if (m < 60) return t("decisions.items.minNazad", { m });
  const h = Math.round(m / 60);
  if (h < 24) return t("decisions.items.chNazad", { h });
  return new Intl.DateTimeFormat(intlLocale(), { timeZone: "Europe/Riga", day: "numeric", month: "short" }).format(new Date(iso));
};

function useAct() {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const act = (url: string, body: unknown, fail: string) => run(async () => {
    try {
      const r = await api<{ message?: string }>(url, { method: "POST", body });
      toast.ok(r.message ?? t("decisions.common.gotovo"));
      router.refresh();
      return true;
    } catch (e) { toast.error(e, fail); return false; }
  });
  return { busy, act };
}

/** «Проверить задачу»: Принять · Вернуть (комментарий обязателен). */
export function ReviewRow({ it }: { it: RowItem }) {
  const { busy, act } = useAct();
  const [ret, setRet] = useState(false);
  const [text, setText] = useState("");
  const url = `/api/decisions/tasks/${it.taskId}`;
  return (
    <li className="space-y-2 px-4 py-3">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <Icon name="check" className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
        <div className="min-w-0 flex-1">
          <Link href={it.href} className="block font-medium hover:text-primary">{it.title}</Link>
          <p className="text-sm text-muted">{[it.body, ago(it.at)].filter(Boolean).join(" · ")}</p>
        </div>
        <div className="flex w-full gap-2 sm:w-auto">
          <button type="button" className="btn-primary min-h-[44px] flex-1 sm:flex-none" disabled={busy} onClick={() => act(url, { action: "accept" }, t("decisions.items.neUdalosPrinyat"))}>{t("decisions.items.prinyat")}</button>
          <button type="button" className="btn-ghost min-h-[44px] flex-1 sm:flex-none" disabled={busy} aria-expanded={ret} onClick={() => setRet((v) => !v)}>{t("decisions.items.vernut")}</button>
        </div>
      </div>
      {ret && (
        <form className="space-y-2 sm:pl-8" onSubmit={async (e) => { e.preventDefault(); if (await act(url, { action: "return", comment: text }, t("decisions.items.neUdalosVernut"))) setRet(false); }}>
          <textarea autoFocus required rows={2} className="input w-full text-sm" placeholder={t("decisions.items.chtoIspravitIspolnitelUvidit")} value={text} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) (e.currentTarget.form as HTMLFormElement).requestSubmit(); }} />
          <div className="flex gap-2"><button className="btn-primary min-h-[44px]" disabled={busy || !text.trim()}>{t("decisions.items.vernutSKommentariem")}</button><button type="button" className="btn-quiet min-h-[44px]" onClick={() => setRet(false)}>{t("decisions.items.otmena")}</button></div>
        </form>
      )}
    </li>
  );
}

/** Упоминание / назначение / FYI: Ответить здесь (комментарий в объект) · Готово · Завтра · ✓ Видел. */
export function NotificationRow({ it, resolved }: { it: RowItem; resolved?: boolean }) {
  const { busy, act } = useAct();
  const [reply, setReply] = useState(false);
  const [text, setText] = useState("");
  const keys = new Set((it.actions ?? []).map((a) => a.key));
  const url = (a: string) => `/api/notifications/${it.notificationId}/${a}`;
  const canReply = it.kind === "mention";
  const step = it.kind === "ai_step";
  const icon = it.kind === "mention" ? "chat" : it.kind === "assignment" || step ? "task" : "bell";
  return (
    <li className={clsx("space-y-2 px-4 py-3", resolved && "opacity-80", it.overdue && !resolved && "border-l-2 border-bad")} data-overdue={it.overdue && !resolved ? "" : undefined}>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <Icon name={icon} className="mt-0.5 h-5 w-5 shrink-0 text-muted" />
        <div className="min-w-0 flex-1">
          <Link href={it.href} className="block font-medium hover:text-primary">{it.title}<RowMarks count={it.count} overdue={it.overdue && !resolved} dueAt={it.dueAt} /></Link>
          {it.body && <p className="line-clamp-2 text-sm text-ink-2">{it.body}</p>}
          <p className="text-xs text-muted">{resolved && it.resolvedAt ? t("decisions.items.resheno", { resolvedAt: ago(it.resolvedAt) }) : ago(it.at)}</p>
        </div>
        {!resolved && step && (
          <div className="flex w-full flex-wrap gap-2 sm:w-auto"><Link href={it.href} className="btn-primary min-h-[44px] flex-1 text-center sm:flex-none">{t("decisions.items.vypolnitShag")}</Link></div>
        )}
        {!resolved && !step && (
          <div className="flex w-full flex-wrap gap-2 sm:w-auto">
            {canReply && <button type="button" className="btn-ghost min-h-[44px] flex-1 sm:flex-none" aria-expanded={reply} onClick={() => setReply((v) => !v)}>{t("decisions.items.otvetitZdes")}</button>}
            {keys.has("done") && <button type="button" className="btn-primary min-h-[44px] flex-1 sm:flex-none" disabled={busy} onClick={() => act(url("done"), {}, t("decisions.items.neUdalosZakrytZadachu"))}>{t("decisions.common.gotovo")}</button>}
            {keys.has("tomorrow") && <button type="button" className="btn-ghost min-h-[44px] flex-1 sm:flex-none" disabled={busy} onClick={() => act(url("tomorrow"), {}, t("decisions.items.neUdalosPerenesti"))}>{t("decisions.items.zavtra")}</button>}
            <button type="button" className="btn-quiet min-h-[44px] flex-1 sm:flex-none" disabled={busy} onClick={() => act(url(keys.has("seen") ? "seen" : "resolve"), {}, t("decisions.items.neUdalosOtmetit"))}>{keys.has("seen") ? t("decisions.failures.videl") : t("decisions.items.ponyatno")}</button>
          </div>
        )}
      </div>
      {reply && (
        <form className="space-y-2 sm:pl-8" onSubmit={async (e) => { e.preventDefault(); if (await act(url("reply"), { text }, t("decisions.items.neUdalosOtpravitOtvet"))) { setReply(false); setText(""); } }}>
          <textarea autoFocus required rows={2} className="input w-full text-sm" placeholder={t("decisions.items.otvetPoyavitsyaKommentariemV")} value={text} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) (e.currentTarget.form as HTMLFormElement).requestSubmit(); }} />
          <p className="text-xs text-muted">{t("decisions.items.vnutrenneeKlientNeVidit")}</p>
          <div className="flex gap-2"><button className="btn-primary min-h-[44px]" disabled={busy || !text.trim()}>{t("decisions.items.otvetit")}</button><button type="button" className="btn-quiet min-h-[44px]" onClick={() => setReply(false)}>{t("decisions.items.otmena")}</button></div>
        </form>
      )}
    </li>
  );
}
