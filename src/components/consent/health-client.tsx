"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toast";
import { useStepUp } from "@/components/security/step-up";
import { decideWaiverAction, issueWaiverLinkAction, showWaiverAction, type SerializedDetails } from "@/lib/health/actions";

/** One-time link for the guest: shown once, copy / open, never stored. */
export function WaiverLinkButton({ contactId, bookingId, label = "Ссылка на анкету" }: { contactId: string; bookingId?: string | null; label?: string }) {
  const toast = useToast();
  const [pending, start] = useTransition();
  const [url, setUrl] = useState<string | null>(null);
  return (
    <div className="space-y-2">
      <button type="button" className="btn-ghost min-h-[44px]" disabled={pending} onClick={() => start(async () => {
        const r = await issueWaiverLinkAction(contactId, bookingId);
        if (r.ok) setUrl(r.url); else toast.show({ text: r.error, tone: "bad" });
      })}>{label}</button>
      {url && (
        <div role="status" className="rounded-xl border border-line bg-surface-sunken p-3 text-sm">
          <p className="mb-1 text-xs text-muted">Ссылка показана один раз. Скопируйте или откройте для гостя.</p>
          <input readOnly className="input w-full text-xs" value={url} onFocus={(e) => e.currentTarget.select()} aria-label="Ссылка на анкету" />
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className="btn-ghost min-h-[44px]" onClick={async () => { await navigator.clipboard?.writeText(url).catch(() => {}); toast.ok("Ссылка скопирована"); }}>Скопировать</button>
            <a className="btn-ghost min-h-[44px]" href={url} target="_blank" rel="noreferrer noopener">Открыть для гостя</a>
          </div>
        </div>
      )}
    </div>
  );
}

const RESULT_WORD = { ok: "допущен", needs_review: "нужно решить", blocked: "нельзя" } as const;

/** Answers «yes» + the decision: owner (or `health.details.read`) only; the server asks for a code (step-up) and logs every read. */
export function WaiverDetailsPanel({ waiverId }: { waiverId: string }) {
  const router = useRouter();
  const toast = useToast();
  const { guard, dialog } = useStepUp();
  const [pending, start] = useTransition();
  const [d, setD] = useState<SerializedDetails | null>(null);
  const [note, setNote] = useState("");
  return (
    <div className="space-y-2">
      {!d && <button type="button" className="btn-ghost min-h-[44px]" disabled={pending} onClick={() => start(async () => {
        const r = await guard(() => showWaiverAction(waiverId), (x) => !x.ok && !!x.stepUp);
        if (r.ok) setD(r.details); else toast.show({ text: r.error, tone: "bad" });
      })}>Показать ответы анкеты</button>}
      {d && (
        <div className="rounded-xl border border-line p-3 text-sm" data-testid="waiver-details">
          <p className="text-xs text-muted">Версия {d.version}. Просмотр записан в журнал.</p>
          {d.purged ? <p className="mt-1">Срок хранения вышел: ответы удалены.</p> : d.items.length === 0 ? <p className="mt-1">Гость подтвердил отсутствие противопоказаний из списка версии {d.version}.</p> : (
            <ul className="mt-1 list-disc space-y-0.5 pl-5">{d.items.map((i) => <li key={i.id}>{i.label}</li>)}</ul>
          )}
          {d.note && <p className="mt-1">Уточнение гостя: {d.note}</p>}
          {d.reviewNote && <p className="mt-1 text-ink-2">Заметка владельца: {d.reviewNote}</p>}
          {!d.purged && d.result !== "ok" && (
            <div className="mt-3 space-y-2 border-t border-line pt-3">
              <p className="text-xs text-muted">Результат по правилам: {RESULT_WORD[d.result]}. {d.decision ? `Решение: ${d.decision === "allowed" ? "допустить" : "не допускать"}.` : "Решение не принято."}</p>
              <input className="input w-full" maxLength={500} placeholder="Заметка к решению (по желанию)" value={note} onChange={(e) => setNote(e.target.value)} />
              <div className="flex flex-wrap gap-2">
                {(["allowed", "denied"] as const).map((dec) => (
                  <button key={dec} type="button" disabled={pending} className={dec === "allowed" ? "btn-primary min-h-[44px]" : "btn-ghost min-h-[44px] text-bad"} onClick={() => start(async () => {
                    const r = await guard(() => decideWaiverAction(waiverId, dec, note), (x) => !x.ok && !!x.stepUp);
                    if (r.ok) { toast.ok(dec === "allowed" ? "Допуск подтверждён" : "Допуск отклонён"); setD(null); router.refresh(); } else toast.show({ text: r.error, tone: "bad" });
                  })}>{dec === "allowed" ? "Допустить" : "Не допускать"}</button>
                ))}
              </div>
            </div>
          )}
          <button type="button" className="btn-quiet mt-2 min-h-[44px] text-xs" onClick={() => setD(null)}>Скрыть</button>
        </div>
      )}
      {dialog}
    </div>
  );
}
