"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { api } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";
import { Icon } from "@/components/ui";

export type RowItem = {
  id: string; kind: string; title: string; body?: string; at: string; href: string; actorName?: string | null;
  notificationId?: string; taskId?: string; actions?: { key: string; label: string }[]; resolvedAt?: string | null; overdue?: boolean;
};

const ago = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (m < 1) return "только что";
  if (m < 60) return `${m} мин назад`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} ч назад`;
  return new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Riga", day: "numeric", month: "short" }).format(new Date(iso));
};

function useAct() {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const act = (url: string, body: unknown, fail: string) => run(async () => {
    try {
      const r = await api<{ message?: string }>(url, { method: "POST", body });
      toast.ok(r.message ?? "Готово");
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
          <button type="button" className="btn-primary min-h-[44px] flex-1 sm:flex-none" disabled={busy} onClick={() => act(url, { action: "accept" }, "Не удалось принять")}>Принять</button>
          <button type="button" className="btn-ghost min-h-[44px] flex-1 sm:flex-none" disabled={busy} aria-expanded={ret} onClick={() => setRet((v) => !v)}>Вернуть</button>
        </div>
      </div>
      {ret && (
        <form className="space-y-2 sm:pl-8" onSubmit={async (e) => { e.preventDefault(); if (await act(url, { action: "return", comment: text }, "Не удалось вернуть")) setRet(false); }}>
          <textarea autoFocus required rows={2} className="input w-full text-sm" placeholder="Что исправить? Исполнитель увидит это комментарием в задаче" value={text} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) (e.currentTarget.form as HTMLFormElement).requestSubmit(); }} />
          <div className="flex gap-2"><button className="btn-primary min-h-[44px]" disabled={busy || !text.trim()}>Вернуть с комментарием</button><button type="button" className="btn-quiet min-h-[44px]" onClick={() => setRet(false)}>Отмена</button></div>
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
    <li className={clsx("space-y-2 px-4 py-3", resolved && "opacity-80")}>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <Icon name={icon} className="mt-0.5 h-5 w-5 shrink-0 text-muted" />
        <div className="min-w-0 flex-1">
          <Link href={it.href} className="block font-medium hover:text-primary">{it.title}</Link>
          {it.body && <p className="line-clamp-2 text-sm text-ink-2">{it.body}</p>}
          <p className="text-xs text-muted">{resolved && it.resolvedAt ? `Решено ${ago(it.resolvedAt)}` : ago(it.at)}</p>
        </div>
        {!resolved && step && (
          <div className="flex w-full flex-wrap gap-2 sm:w-auto"><Link href={it.href} className="btn-primary min-h-[44px] flex-1 text-center sm:flex-none">Выполнить шаг</Link></div>
        )}
        {!resolved && !step && (
          <div className="flex w-full flex-wrap gap-2 sm:w-auto">
            {canReply && <button type="button" className="btn-ghost min-h-[44px] flex-1 sm:flex-none" aria-expanded={reply} onClick={() => setReply((v) => !v)}>Ответить здесь</button>}
            {keys.has("done") && <button type="button" className="btn-primary min-h-[44px] flex-1 sm:flex-none" disabled={busy} onClick={() => act(url("done"), {}, "Не удалось закрыть задачу")}>Готово</button>}
            {keys.has("tomorrow") && <button type="button" className="btn-ghost min-h-[44px] flex-1 sm:flex-none" disabled={busy} onClick={() => act(url("tomorrow"), {}, "Не удалось перенести")}>Завтра</button>}
            <button type="button" className="btn-quiet min-h-[44px] flex-1 sm:flex-none" disabled={busy} onClick={() => act(url(keys.has("seen") ? "seen" : "resolve"), {}, "Не удалось отметить")}>{keys.has("seen") ? "✓ Видел" : "✓ Понятно"}</button>
          </div>
        )}
      </div>
      {reply && (
        <form className="space-y-2 sm:pl-8" onSubmit={async (e) => { e.preventDefault(); if (await act(url("reply"), { text }, "Не удалось отправить ответ")) { setReply(false); setText(""); } }}>
          <textarea autoFocus required rows={2} className="input w-full text-sm" placeholder="Ответ появится комментарием в карточке" value={text} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) (e.currentTarget.form as HTMLFormElement).requestSubmit(); }} />
          <p className="text-xs text-muted">Внутреннее, клиент не видит · ⌘↵ отправить</p>
          <div className="flex gap-2"><button className="btn-primary min-h-[44px]" disabled={busy || !text.trim()}>Ответить</button><button type="button" className="btn-quiet min-h-[44px]" onClick={() => setReply(false)}>Отмена</button></div>
        </form>
      )}
    </li>
  );
}
