"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "./use-submit";
import { api as request } from "@/lib/api-client";
import type { ProfileSuggestion } from "@/lib/db/schema";
import { t } from "@/i18n";

const LABEL: Record<ProfileSuggestion["field"], string> = { get tone() { return t("clients.common.ton"); }, get best_time() { return t("clients.common.luchsheeVremya"); }, get decision_maker() { return t("clients.common.ktoReshaet"); }, get occasion() { return t("clients.common.povod"); }, get interest() { return t("clients.understanding.chtoIschet"); } };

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
      else if (r.result?.mode === "ai" && r.result.added === 0) setNote(t("clients.understanding.novyhPredlozheniyNet"));
      else if (ok) toast.ok(ok);
      router.refresh();
    } catch (e) { toast.error(e); }
  });
  return (
    <section aria-label={t("clients.understanding.ponimanieKlienta")} data-understanding>
      <div className="mb-1 flex items-center justify-between gap-2">
        <h3 className="text-xs font-medium text-muted"><span aria-hidden className="text-ai">✦ </span>{t("clients.understanding.ponimanieKlienta")}</h3>
        {canEdit && <button type="button" disabled={busy} onClick={() => call({ action: "extract" })} className="btn-quiet min-h-[40px] px-2 py-1 text-xs">{busy ? t("clients.understanding.chitayu") : t("clients.understanding.obnovit")}</button>}
      </div>
      {chips.length === 0 && <p className="text-xs text-muted">{t("clients.understanding.predlozheniyNetOniPoyavlyayutsya")}</p>}
      <ul className="space-y-1.5">
        {chips.map((c) => (
          <li key={c.id} className="rounded-lg border border-ai/25 bg-ai-soft px-2.5 py-1.5 text-sm">
            <div><span className="text-muted">{LABEL[c.field]}: </span><b className="break-words font-semibold">{c.value}</b></div>
            <div className="mt-0.5 break-words text-xs text-muted">«{c.quote}»</div>
            {canEdit && <div className="mt-1 flex gap-1.5">
              <button type="button" disabled={busy} onClick={() => call({ action: "accept", id: c.id }, t("clients.understanding.dobavlenoVProfil"))} className="btn-ghost min-h-[40px] px-3 py-1 text-small">{t("clients.common.verno")}</button>
              <button type="button" disabled={busy} onClick={() => call({ action: "dismiss", id: c.id })} className="btn-quiet min-h-[40px] px-3 py-1 text-small">{t("clients.understanding.net")}</button>
            </div>}
          </li>
        ))}
      </ul>
      {note && <p role="status" className="mt-1 text-xs text-muted">{note}</p>}
    </section>
  );
}
