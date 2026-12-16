"use client";
/**
 * «ИИ предлагает ответ» над полем ввода (Main.dc.html, стиль карточки заявки): первый ответ новой заявке, который написал ИИ.
 * Отправить · Изменить и отправить · Не отправлять (причина одним нажатием). Ничего не уходит без нажатия; каждая правка и каждое
 * «Не отправлять» учат ИИ («Чему научился ИИ → Ответы клиентам»). Канал не подключён — «Скопировать и отметить отправленным».
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { useToast } from "@/components/ui/toast";
import { api as request } from "@/lib/api-client";
import { useSubmit } from "@/components/crm/use-submit";
import type { AiReplyView } from "@/lib/messaging/first-reply";
import { hm } from "@/lib/time";
import { t as tl } from "@/i18n";
import { copyText } from "./thread";

const REASONS = ["misunderstood", "tone", "extra", "promise", "other"] as const;

export function AiReplyCard({ conversationId, draft, canSend, windowClosed }: { conversationId: string; draft: NonNullable<AiReplyView>; canSend: boolean; windowClosed: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [mode, setMode] = useState<"view" | "edit" | "reject">("view");
  const [text, setText] = useState(draft.text);
  const [reason, setReason] = useState<(typeof REASONS)[number] | null>(null);
  const [why, setWhy] = useState("");
  const post = (body: object, ok: string) => run(async () => {
    try {
      const r = await request<{ delivery?: string }>(`/api/inbox/${conversationId}/ai-reply`, { method: "POST", body });
      if (r.delivery === "failed") toast.show({ text: tl("aireply.card.notDelivered"), tone: "bad" }); else toast.ok(ok);
      setMode("view"); router.refresh();
    } catch (e) { toast.error(e, tl("aireply.card.failed")); }
  });
  const send = (edited?: string) => {
    const body = { action: "send", draftId: draft.draftId, ...(edited !== undefined ? { text: edited } : {}), ...(canSend ? {} : { manual: true }) };
    if (!canSend) void copyText(edited ?? draft.text);
    void post(body, canSend ? tl("aireply.card.sent") : tl("aireply.card.markedSent"));
  };
  const blocked = windowClosed && canSend;
  return (
    <section data-ai-reply-card className="mb-2 rounded-xl border border-ai/30 bg-white px-3 py-2.5 text-sm shadow-sm" aria-label={tl("aireply.card.title")}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-semibold text-ai"><span aria-hidden>✦ </span>{tl("aireply.card.title")}</span>
        <span className="chip bg-stone text-ink-2">{draft.language.toUpperCase()}</span>
        {draft.night && <span className="chip bg-stone text-ink-2" title={tl("aireply.card.nightHint")}>{tl("aireply.card.night", { time: hm(draft.createdAt) })}</span>}
        {draft.healthFlag && <span className="chip bg-warn/10 text-warn-text" data-health-flag>{tl("aireply.card.health")}</span>}
        {draft.rules > 0 && <span className="chip bg-stone text-muted">{tl("aireply.card.rules", { n: draft.rules })}</span>}
      </div>
      {draft.understood && <p className="mt-1.5 text-small"><span className="text-muted">{tl("aireply.card.understood")}</span> {draft.understood}</p>}
      {draft.missing.length > 0 && <p className="text-small"><span className="text-muted">{tl("aireply.card.asks")}</span> {draft.missing.join(", ")}</p>}
      {draft.holdReason && <p className="mt-1 text-micro text-warn-text">{tl("aireply.card.held", { reason: draft.holdReason })}</p>}
      {mode === "edit" ? (
        <textarea value={text} maxLength={4000} rows={5} onChange={(e) => setText(e.target.value)} aria-label={tl("aireply.card.editLabel")} autoFocus
          className="input mt-2 block w-full resize-y text-body" />
      ) : (
        <p className="mt-2 whitespace-pre-wrap rounded-lg bg-stone px-3 py-2 text-body" data-draft-text>{draft.text}</p>
      )}
      {mode === "reject" && (
        <div className="mt-2 space-y-2" role="group" aria-label={tl("aireply.card.whyTitle")}>
          <p className="text-small text-muted">{tl("aireply.card.whyTitle")}</p>
          <div className="flex flex-wrap gap-1.5">
            {REASONS.map((r) => (
              <button key={r} type="button" aria-pressed={reason === r} onClick={() => setReason(reason === r ? null : r)}
                className={clsx("min-h-[36px] rounded-full border px-3 text-small font-semibold", reason === r ? "border-primary bg-primary/10 text-primary" : "border-line text-ink-2")}>{tl(`aireply.reason.${r}`)}</button>
            ))}
          </div>
          <input className="input min-h-[40px] w-full" maxLength={300} value={why} onChange={(e) => setWhy(e.target.value)} placeholder={tl("aireply.card.whyPlaceholder")} aria-label={tl("aireply.card.whyPlaceholder")} />
        </div>
      )}
      {blocked && <p className="mt-1 text-micro text-warn-text">{tl("aireply.card.windowClosed")}</p>}
      <div className="mt-2 flex flex-wrap gap-1.5">
        {mode === "view" && <>
          <button type="button" disabled={busy || blocked} onClick={() => send()} className="btn-primary min-h-[44px] px-3 text-small">{canSend ? tl("aireply.card.send") : tl("aireply.card.copySend")}</button>
          <button type="button" disabled={busy || blocked} onClick={() => setMode("edit")} className="btn-ghost min-h-[44px] px-3 text-small">{tl("aireply.card.edit")}</button>
          <button type="button" disabled={busy} onClick={() => setMode("reject")} className="btn-quiet min-h-[44px] px-3 text-small">{tl("aireply.card.reject")}</button>
        </>}
        {mode === "edit" && <>
          <button type="button" disabled={busy || !text.trim()} onClick={() => send(text)} className="btn-primary min-h-[44px] px-3 text-small">{canSend ? tl("aireply.card.send") : tl("aireply.card.copySend")}</button>
          <button type="button" disabled={busy} onClick={() => { setMode("view"); setText(draft.text); }} className="btn-quiet min-h-[44px] px-3 text-small">{tl("inbox.common.cancel")}</button>
        </>}
        {mode === "reject" && <>
          <button type="button" disabled={busy} onClick={() => void post({ action: "reject", draftId: draft.draftId, ...(reason ? { reason } : {}), ...(why.trim() ? { text: why.trim() } : {}) }, tl("aireply.card.rejected"))}
            className="btn-ghost min-h-[44px] px-3 text-small">{tl("aireply.card.rejectConfirm")}</button>
          <button type="button" disabled={busy} onClick={() => setMode("view")} className="btn-quiet min-h-[44px] px-3 text-small">{tl("inbox.common.cancel")}</button>
        </>}
      </div>
      <p className="mt-1 text-micro text-muted">{tl("aireply.card.footer")}</p>
    </section>
  );
}
