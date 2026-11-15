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

export type OutboxItem = { id: string; title: string; draft: string; channel: string | null; contactId: string | null; name: string | null; phone: string | null; email: string | null; dueLabel: string | null; overdue: boolean; highlight: boolean };

/** «К отправке»: tasks with a ready text. Copy / open WhatsApp / call, then «Отправлено» records the message and closes the task. */
export function OutboxCard({ it }: { it: OutboxItem }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [text, setText] = useState(it.draft);
  const [del, setDel] = useState(false);
  const dirty = text !== it.draft;
  const wa = waHref(it.phone, text);
  const tel = telHref(it.phone);
  const act = (fn: () => Promise<unknown>, ok: string, fail: string) => run(async () => {
    try { await fn(); toast.ok(ok); router.refresh(); } catch (x) { toast.error(x, fail); }
  });
  return (
    <li id={`task-${it.id}`} className={clsx("card space-y-2.5 p-4", it.highlight && "ring-2 ring-primary")}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <p className="text-sm font-semibold">{it.contactId ? <a href={`/crm/contacts/${it.contactId}`} className="hover:text-primary">{it.name ?? "Клиент"}</a> : (it.name ?? "Без клиента")}</p>
        <p className={clsx("text-xs", it.overdue ? "font-semibold text-bad" : "text-muted")}>{it.dueLabel ?? "без срока"}</p>
      </div>
      <p className="text-xs text-muted">{it.title}</p>
      <textarea aria-label="Текст сообщения" rows={4} className="input w-full resize-y text-sm" value={text} onChange={(e) => setText(e.target.value)} />
      {!it.phone && !it.email && <p className="text-xs font-medium text-warn">У клиента нет телефона и почты: скопируйте текст и отправьте вручную.</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-ghost min-h-[44px]" onClick={async () => { toast.show({ text: (await copyText(text)) ? "Текст скопирован" : "Не удалось скопировать, выделите текст вручную", tone: "ok" }); }}>Копировать</button>
        {wa && <a className="btn-ghost min-h-[44px]" href={wa} target="_blank" rel="noreferrer">WhatsApp</a>}
        {tel && <a className="btn-ghost min-h-[44px]" href={tel}>Позвонить</a>}
        {it.email && <a className="btn-ghost min-h-[44px]" href={`mailto:${it.email}?body=${encodeURIComponent(text)}`}>Почта</a>}
        {dirty && <button type="button" className="btn-quiet min-h-[44px]" disabled={busy} onClick={() => act(() => request(`/api/tasks/${it.id}`, { method: "PATCH", body: { draft: text } }), "Текст сохранён", "Не удалось сохранить текст")}>Сохранить текст</button>}
        <button type="button" className="btn-primary min-h-[44px]" disabled={busy || !text.trim()} onClick={() => act(() => request(`/api/tasks/${it.id}/sent`, { method: "POST", body: { text } }), "Отмечено: отправлено", "Не удалось отметить отправку")}>{busy ? "…" : "Отправлено"}</button>
      </div>
      <div className="flex flex-wrap gap-2 text-xs">
        <button type="button" className="font-semibold text-primary" disabled={busy} onClick={() => act(() => request(`/api/tasks/${it.id}`, { method: "PATCH", body: { postpone: "tomorrow" } }), "Отложено на завтра (в рабочее окно отправки)", "Не удалось отложить")}>Отложить на завтра</button>
        <button type="button" className="font-semibold text-bad" disabled={busy} onClick={() => setDel(true)}>Удалить</button>
      </div>
      <ConfirmDialog open={del} onClose={() => setDel(false)} busy={busy} danger title="Удалить задачу без отправки?" description="Текст сообщения будет потерян."
        confirmLabel="Удалить" onConfirm={() => act(() => request(`/api/tasks/${it.id}`, { method: "DELETE" }), "Задача удалена", "Не удалось удалить")} />
    </li>
  );
}
