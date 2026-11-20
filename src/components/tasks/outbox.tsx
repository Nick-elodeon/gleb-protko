"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { api as request } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { ConfirmDialog } from "@/components/ui/confirm";
import { useSubmit } from "@/components/crm/use-submit";
import { copyText } from "@/components/inbox/thread";
import { telHref, waHref } from "@/components/ui/contact-link";
import { t } from "@/i18n";

export type OutboxItem = { id: string; title: string; draft: string; channel: string | null; contactId: string | null; name: string | null; phone: string | null; email: string | null; dueLabel: string | null; overdue: boolean; highlight: boolean };

/** «К отправке»: tasks with a ready text. Copy / open WhatsApp / call, then «Отправлено» records the message and closes the task. */
export function OutboxCard({ it, onDone }: { it: OutboxItem; onDone?: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [text, setText] = useState(it.draft);
  const [del, setDel] = useState(false);
  const dirty = text !== it.draft;
  const wa = waHref(it.phone, text);
  const tel = telHref(it.phone);
  const heading = it.title.replace(/^Отправить\s+/i, "").replace(new RegExp(`:\\s*${(it.name ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`), "").replace(/^./, (c) => c.toUpperCase());
  const act = (fn: () => Promise<unknown>, ok: string, fail: string) => run(async () => {
    try { await fn(); toast.ok(ok); router.refresh(); onDone?.(); } catch (x) { toast.error(x, fail); }
  });
  return (
    <li id={`task-${it.id}`} className={clsx("card space-y-2.5 p-4", it.highlight && "ring-2 ring-primary")}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <p className="text-sm font-semibold">{heading}</p>
        <p className={clsx("text-xs", it.overdue ? "font-semibold text-bad-text" : "text-muted")}>{it.overdue ? t("tasks.outbox.prosrocheno", { dueLabel: it.dueLabel ?? "" }) : (it.dueLabel ?? t("common.common.bezSroka"))}</p>
      </div>
      <p className="flex flex-wrap items-center gap-x-2 text-sm">
        {it.contactId ? <a href={`/crm/contacts/${it.contactId}`} className="font-medium hover:text-primary">{it.name ?? t("common.common.klient")}</a> : <span className="font-medium">{it.name ?? t("tasks.outbox.bezKlienta")}</span>}
        {it.phone && (tel ? <a href={tel} className="num inline-flex min-h-[44px] items-center text-primary hover:underline sm:min-h-0">{it.phone}</a> : <span className="num text-muted">{it.phone}</span>)}
      </p>
      <textarea aria-label={t("tasks.outbox.tekstSoobscheniya")} rows={4} className="input min-h-[104px] w-full resize-y text-sm" value={text} onChange={(e) => setText(e.target.value)}
        ref={(el) => { if (el) { el.style.height = "auto"; el.style.height = `${Math.min(el.scrollHeight + 2, 320)}px`; } }} />
      {!it.phone && !it.email && <p className="text-xs font-medium text-warn-text">{t("tasks.outbox.uKlientaNetTelefona")}</p>}
      <div className="flex flex-wrap gap-2">
        {wa && <a className="btn min-h-[44px] w-full bg-[#1f9d55] text-white hover:bg-[#188046] sm:w-auto" href={wa} target="_blank" rel="noreferrer">WhatsApp</a>}
        <button type="button" className="btn-ghost min-h-[44px] max-sm:flex-1" onClick={async () => { toast.show({ text: (await copyText(text)) ? t("common.common.tekstSkopirovan") : t("tasks.outbox.neUdalosSkopirovatVydelite"), tone: "ok" }); }}>{t("common.common.kopirovat")}</button>
        {it.email && <a className="btn-ghost min-h-[44px] max-sm:flex-1" href={`mailto:${it.email}?body=${encodeURIComponent(text)}`}>{t("common.common.pochta")}</a>}
        {dirty && <button type="button" className="btn-quiet min-h-[44px]" disabled={busy} onClick={() => act(() => request(`/api/tasks/${it.id}`, { method: "PATCH", body: { draft: text } }), t("tasks.outbox.tekstSohranen"), t("tasks.outbox.neUdalosSohranitTekst"))}>{t("tasks.outbox.sohranitTekst")}</button>}
        <details className="relative max-sm:flex-none">
          <summary className="btn-quiet flex min-h-[44px] cursor-pointer list-none items-center" aria-label={t("tasks.common.escheDeystviya")}>⋯</summary>
          <div className="absolute right-0 z-20 mt-1 w-60 rounded-xl border border-line bg-white py-1 shadow-pop">
            {tel && <a className="flex min-h-[44px] items-center px-3 text-sm hover:bg-stone" href={tel}>{t("common.common.pozvonit2")}</a>}
            <button type="button" className="flex min-h-[44px] w-full items-center px-3 text-left text-sm hover:bg-stone" disabled={busy} onClick={() => act(() => request(`/api/tasks/${it.id}`, { method: "PATCH", body: { postpone: "tomorrow" } }), t("tasks.outbox.otlozhenoNaZavtraV"), t("tasks.outbox.neUdalosOtlozhit"))}>{t("tasks.common.otlozhitNaZavtra")}</button>
            <button type="button" className="flex min-h-[44px] w-full items-center px-3 text-left text-sm text-bad-text hover:bg-stone" disabled={busy} onClick={() => setDel(true)}>{t("tasks.outbox.neNuzhnoOtpravlyat")}</button>
          </div>
        </details>
      </div>
      <button type="button" className="btn-primary min-h-[48px] w-full" disabled={busy || !text.trim()} onClick={() => act(() => request(`/api/tasks/${it.id}/sent`, { method: "POST", body: { text } }), t("tasks.outbox.otmechenoOtpravleno"), t("tasks.outbox.neUdalosOtmetitOtpravku"))}>{busy ? "…" : t("common.common.otpravleno2")}</button>
      <ConfirmDialog open={del} onClose={() => setDel(false)} busy={busy} danger title={t("tasks.outbox.neOtpravlyatEtoSoobschenie")} description={t("tasks.outbox.zadachaZakroetsyaBezOtpravki")}
        confirmLabel={t("tasks.outbox.neOtpravlyat")} onConfirm={() => act(() => request(`/api/tasks/${it.id}`, { method: "DELETE" }), t("tasks.outbox.zadachaUdalena"), t("tasks.outbox.neUdalosUdalit"))} />
    </li>
  );
}
