"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";
import { requestErasureAction, withdrawConsentsAction, setNoAiAction } from "@/lib/data/actions";

/** Step «Удалить»: the dry run is drawn by the server page; this part asks for the owner's decision (approval `data.delete`). */
export function ErasePanel({ contactId, blockers, alreadyErased, pendingApproval }: { contactId: string; blockers: { code: string; text: string }[]; alreadyErased: boolean; pendingApproval: string | null }) {
  const toast = useToast();
  const router = useRouter();
  const { busy, run } = useSubmit();
  const [force, setForce] = useState(false);
  const needs = blockers.length > 0;
  if (alreadyErased) return <p className="text-sm text-muted">Данные этого клиента уже стёрты, повторять нечего.</p>;
  if (pendingApproval) return <p className="text-sm">Запрос на стирание уже ждёт решения владельца. <Link href="/decisions" className="font-semibold text-primary">Открыть «Решения»</Link></p>;
  return (
    <div className="space-y-3">
      {needs && (
        <div role="alert" className="rounded-lg border border-warn/40 bg-warn/10 p-3 text-sm">
          <b>Прежде чем удалять:</b>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">{blockers.map((b) => <li key={b.code}>{b.text}</li>)}</ul>
          <label className="mt-2 flex min-h-[44px] items-center gap-2"><input type="checkbox" className="h-5 w-5" checked={force} onChange={(e) => setForce(e.target.checked)} /><span>Понимаю последствия, всё равно стереть данные</span></label>
        </div>
      )}
      <button type="button" className="btn-primary min-h-[44px] w-full sm:w-auto" disabled={busy || (needs && !force)}
        onClick={() => run(async () => {
          const r = await requestErasureAction({ contactId, force });
          if (!r.ok) { toast.error(new Error(r.error), "Не удалось запросить стирание"); return; }
          toast.ok("Запрос отправлен в «Решения». Пока владелец не утвердил, ничего не удалено.");
          router.refresh();
        })}>{busy ? "Отправляем…" : "Запросить стирание"}</button>
      <p className="text-xs text-muted">Это только запрос. Удаление выполнится после вашего решения в «Решениях» (с кодом, если включена 2FA) и не отменяется.</p>
    </div>
  );
}

/** «Отозвать согласие» and «не обрабатывать ИИ» together: the client's two privacy switches. */
export function PrivacySwitches({ contactId, granted, noAi }: { contactId: string; granted: number; noAi: boolean }) {
  const toast = useToast();
  const router = useRouter();
  const { busy, run } = useSubmit();
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn-ghost min-h-[44px]" disabled={busy || granted === 0}
          onClick={() => run(async () => {
            const r = await withdrawConsentsAction(contactId);
            if (!r.ok) { toast.error(new Error(r.error), "Не удалось отозвать"); return; }
            toast.ok(r.count ? `Отозвано согласий: ${r.count}` : "Действующих согласий нет");
            router.refresh();
          })}>Отозвать все согласия{granted ? ` (${granted})` : ""}</button>
        <span className="text-sm text-muted">Рассылки и обработка данных о здоровье прекращаются сразу; история сохраняется.</span>
      </div>
      <label className="flex min-h-[44px] items-start gap-3">
        <input type="checkbox" className="mt-1 h-5 w-5" checked={noAi} disabled={busy}
          onChange={(e) => run(async () => {
            const r = await setNoAiAction(contactId, e.target.checked);
            if (!r.ok) { toast.error(new Error(r.error), "Не удалось сохранить"); return; }
            toast.ok(e.target.checked ? "ИИ не будет обрабатывать данные клиента" : "Флаг снят");
            router.refresh();
          })} />
        <span><b className="text-sm">Не обрабатывать ИИ</b><span className="block text-sm text-muted">Тексты и карточка клиента не попадают в запросы к ИИ (черновики ответов, сводки, анализ).</span></span>
      </label>
    </div>
  );
}
