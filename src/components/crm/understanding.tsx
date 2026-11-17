"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "./use-submit";
import { api as request } from "@/lib/api-client";
import type { ProfileSuggestion } from "@/lib/db/schema";

const LABEL: Record<ProfileSuggestion["field"], string> = { tone: "Тон", best_time: "Лучшее время", decision_maker: "Кто решает", occasion: "Повод", interest: "Что ищет" };

/** «Понимание клиента» (5A): chips proposed from the client's own words. «Верно» writes the profile field, «Нет» hides the chip for good. */
export function Understanding({ contactId, chips, canEdit }: { contactId: string; chips: ProfileSuggestion[]; canEdit: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [note, setNote] = useState<string | null>(null);
  const call = (body: object, ok?: string) => run(async () => {
    setNote(null);
    try {
      const r = await request<{ result?: { mode: "ai"; added: number } | { mode: "manual"; reasonText: string } }>(`/api/contacts/${contactId}/understanding`, { method: "POST", body });
      if (r.result?.mode === "manual") setNote(r.result.reasonText);
      else if (r.result?.mode === "ai" && r.result.added === 0) setNote("Новых предложений нет.");
      else if (ok) toast.ok(ok);
      router.refresh();
    } catch (e) { toast.error(e); }
  });
  return (
    <section aria-label="Понимание клиента" data-understanding>
      <div className="mb-1 flex items-center justify-between gap-2">
        <h3 className="text-xs font-medium text-muted"><span aria-hidden className="text-ai">✦ </span>Понимание клиента</h3>
        {canEdit && <button type="button" disabled={busy} onClick={() => call({ action: "extract" })} className="btn-quiet min-h-[40px] px-2 py-1 text-xs">{busy ? "Читаю…" : "Обновить"}</button>}
      </div>
      {chips.length === 0 && <p className="text-xs text-muted">Предложений нет. Они появляются из сообщений клиента; принимаете их вы.</p>}
      <ul className="space-y-1.5">
        {chips.map((c) => (
          <li key={c.id} className="rounded-lg border border-ai/25 bg-ai-soft px-2.5 py-1.5 text-sm">
            <div><span className="text-muted">{LABEL[c.field]}: </span><b className="break-words font-semibold">{c.value}</b></div>
            <div className="mt-0.5 break-words text-xs text-muted">«{c.quote}»</div>
            {canEdit && <div className="mt-1 flex gap-1.5">
              <button type="button" disabled={busy} onClick={() => call({ action: "accept", id: c.id }, "Добавлено в профиль")} className="btn-ghost min-h-[40px] px-3 py-1 text-[13px]">Верно</button>
              <button type="button" disabled={busy} onClick={() => call({ action: "dismiss", id: c.id })} className="btn-quiet min-h-[40px] px-3 py-1 text-[13px]">Нет</button>
            </div>}
          </li>
        ))}
      </ul>
      {note && <p role="status" className="mt-1 text-xs text-muted">{note}</p>}
    </section>
  );
}
