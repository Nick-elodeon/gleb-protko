"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { Icon } from "@/components/ui";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";
import { api as request } from "@/lib/api-client";
import { dm, hm } from "@/lib/time";
import type { TriageView } from "@/lib/messaging/triage";
import type { SummaryView, SummaryOutput } from "@/lib/messaging/summary";
import { t } from "@/i18n";

const INTENT: Record<string, string> = { get booking() { return t("clients.common.zapis"); }, get price() { return t("clients.aiPanel.cena"); }, get question() { return t("clients.aiPanel.vopros"); }, get complaint() { return t("clients.aiPanel.zhaloba"); }, get cancel() { return t("common.common.otmena"); }, get other() { return t("clients.aiPanel.drugoe"); } };
const URGENCY: Record<string, string> = { get low() { return t("clients.aiPanel.neSrochno"); }, get normal() { return t("clients.aiPanel.obychnayaSrochnost"); }, get high() { return t("common.common.srochno"); } };

type Manual = { mode: "manual"; reasonText: string };
type TriageResp = { result: Manual | { mode: "ai"; approvalId: string | null } };
type SummaryResp = { result: Manual | { mode: "ai"; runId: string; output: SummaryOutput; at: string } };

/**
 * «Разбор ИИ» in a dialog (5A): topic, urgency, a draft reply for «Подставить ответ» and the «Резюме» button.
 * The draft goes into the text box only: nothing is sent until the person presses «Отправить».
 */
export function AiPanel({ conversationId, triage, summary, onUse }: {
  conversationId: string; triage: TriageView; summary: SummaryView; onUse: (text: string, runId: string) => void;
}) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [note, setNote] = useState<string | null>(null);
  const [sum, setSum] = useState<{ runId: string; output: SummaryOutput; at: string; review: string | null; stale: boolean } | null>(
    summary ? { runId: summary.runId, output: summary.output, at: summary.at, review: summary.review, stale: summary.stale } : null);
  const [open, setOpen] = useState(false);

  const prepare = () => run(async () => {
    setNote(null);
    try {
      const r = await request<TriageResp>(`/api/inbox/${conversationId}/ai`, { method: "POST", body: { action: "triage" } });
      if (r.result.mode === "manual") setNote(r.result.reasonText); else { toast.ok(t("clients.aiPanel.razborGotov")); router.refresh(); }
    } catch (e) { toast.error(e, t("clients.aiPanel.nePoluchilosPodgotovitOtvet")); }
  });
  const summarize = () => run(async () => {
    setNote(null);
    try {
      const r = await request<SummaryResp>(`/api/inbox/${conversationId}/ai`, { method: "POST", body: { action: "summary" } });
      if (r.result.mode === "manual") setNote(r.result.reasonText);
      else { setSum({ runId: r.result.runId, output: r.result.output, at: r.result.at, review: null, stale: false }); setOpen(true); }
    } catch (e) { toast.error(e, t("clients.aiPanel.nePoluchilosSdelatRezyume")); }
  });
  const rate = (verdict: "accepted" | "rejected") => run(async () => {
    if (!sum) return;
    try { await request(`/api/inbox/${conversationId}/ai`, { method: "POST", body: { action: "summary_review", runId: sum.runId, verdict } }); setSum({ ...sum, review: verdict }); }
    catch (e) { toast.error(e); }
  });

  return (
    <div data-ai-panel className="mb-2 rounded-xl border border-line bg-stone px-3 py-2 text-sm">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-semibold text-ai"><span aria-hidden>✦ </span>{t("clients.aiPanel.razborIi")}</span>
        {triage && <>
          <span className="chip bg-white text-ink-2">{INTENT[triage.intent] ?? triage.intent}</span>
          <span className={clsx("chip", triage.urgency === "high" ? "bg-bad/10 text-bad-text" : "bg-white text-ink-2")}>{URGENCY[triage.urgency]}</span>
          <span className="chip bg-white text-ink-2">{triage.language}</span>
        </>}
        <span className="ml-auto flex flex-wrap gap-1.5">
          <button type="button" disabled={busy} onClick={summarize} className="btn-quiet min-h-[40px] px-2.5 py-1.5 text-small">{t("clients.aiPanel.rezyume")}</button>
          {!triage?.approval && <button type="button" disabled={busy} onClick={prepare} className="btn-ghost min-h-[40px] px-2.5 py-1.5 text-small">{busy ? t("common.common.gotovlyu") : t("clients.aiPanel.podgotovitOtvet")}</button>}
        </span>
      </div>
      {triage && <p className="mt-1.5 text-small">{triage.summary}{triage.nextAction ? <span className="text-muted">{t("clients.aiPanel.dalshe", { nextAction: triage.nextAction })}</span> : null}</p>}
      {triage?.stale && <p className="mt-1 text-xs text-warn-text">{t("clients.aiPanel.prishloNovoeSoobscheniePosle")}</p>}
      {triage?.approval && (
        <div className="mt-2 rounded-lg border border-line bg-white p-2.5">
          <p className="line-clamp-3 whitespace-pre-wrap text-small">{triage.approval.text}</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <button type="button" onClick={() => onUse(triage.approval!.text, triage.runId)} className="btn-primary min-h-[44px] px-3 py-1.5 text-small">{t("clients.aiPanel.podstavitOtvet")}</button>
            <a href="/decisions" className="btn-quiet min-h-[44px] px-3 py-1.5 text-small">{t("clients.aiPanel.vResheniyah")}</a>
          </div>
          <p className="mt-1 text-micro text-muted">{t("clients.aiPanel.chernovikNeOtpravlyaetsyaSam")}</p>
        </div>
      )}
      {!triage && !note && <p className="mt-1 text-xs text-muted">{t("clients.aiPanel.chernovikOtvetaPoyavitsyaPosle")}</p>}
      {note && <p role="status" className="mt-1.5 text-xs text-muted">{note}</p>}
      {sum && (
        <div className="mt-2 rounded-lg border border-line bg-white p-2.5">
          <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex w-full items-center justify-between text-left text-small font-semibold">
            <span>{t("clients.aiPanel.rezyumePerepiski")}<span className="font-normal text-muted">· {dm(sum.at)} {hm(sum.at)}{sum.stale ? t("clients.aiPanel.ustarelo") : ""}</span></span><Icon name="chevron" className={clsx("h-4 w-4 transition-transform", open && "rotate-90")} />
          </button>
          {open && (
            <div className="mt-2 space-y-1.5 text-small">
              <p>{sum.output.summary}</p>
              {([[t("clients.aiPanel.dogovorilis"), sum.output.decisions], [t("clients.aiPanel.otkryto"), sum.output.open_questions], [t("clients.aiPanel.sdelat"), sum.output.action_items]] as const).map(([h, l]) => l.length > 0 && (
                <div key={h}><div className="text-xs font-medium text-muted">{h}</div><ul className="list-disc pl-5">{l.map((x, i) => <li key={i}>{x}</li>)}</ul></div>
              ))}
              {!sum.review ? (
                <div className="flex gap-1.5 pt-1"><button type="button" disabled={busy} onClick={() => rate("accepted")} className="btn-ghost min-h-[40px] px-3 py-1 text-small">{t("clients.common.verno")}</button>
                  <button type="button" disabled={busy} onClick={() => rate("rejected")} className="btn-quiet min-h-[40px] px-3 py-1 text-small">{t("common.common.neTo")}</button></div>
              ) : <p className="text-xs text-muted">{t("clients.aiPanel.ocenkaSohranena")}</p>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
