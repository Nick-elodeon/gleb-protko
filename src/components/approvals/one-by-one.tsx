"use client";
import { useState } from "react";
import Link from "next/link";
import { createPortal } from "react-dom";
import { api } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";
import type { ApprovalView } from "@/lib/approvals/views";
import { ApprovalCard } from "./approval-card";
import { Drop, MenuItem } from "./menu";

/**
 * «Разобрать по одной» (phone): one card at a time, big buttons at the bottom, no swipes (a swipe can send a client text by accident).
 */
export function OneByOne({ items, onClose, owner }: { items: ApprovalView[]; onClose: () => void; owner?: boolean }) {
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [list] = useState(items);
  const [i, setI] = useState(0);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const cur = list[i];
  const next = () => { setI((n) => n + 1); setRejecting(false); setReason(""); };
  const act = (action: string, body: unknown, ok: string) => run(async () => {
    try { await api(`/api/approvals/${cur.id}/${action}`, { method: "POST", body }); toast.ok(ok); next(); } catch (e) { toast.error(e, "Не получилось"); }
  });
  if (typeof document === "undefined") return null;
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label="Разобрать по одной" data-modal-layer className="fixed inset-0 z-dialog flex flex-col bg-surface">
      <div className="flex items-center gap-3 border-b border-line bg-white px-4 py-3">
        <button type="button" className="btn-quiet min-h-[44px]" onClick={onClose}>← Закрыть</button>
        <p className="ml-auto text-sm text-muted" aria-live="polite">{cur ? `${i + 1} из ${list.length}` : `${list.length} из ${list.length}`}</p>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {cur ? <ApprovalCard key={cur.id} a={cur} onDone={() => {}} big owner={owner} hideActions />
          : (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
              <p className="text-2xl font-semibold">Всё решено ✓</p>
              <p className="text-muted">Следующее: сводка завтра в 08:00.</p>
              <button type="button" className="btn-primary min-h-[52px] w-full max-w-xs" onClick={onClose}>Готово</button>
            </div>
          )}
      </div>
      {cur && (
        <div className="space-y-2 border-t border-line bg-white p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {rejecting ? (
            <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); act("decide", { decision: "reject", reason: reason.trim() || undefined }, "Отклонено"); }}>
              <textarea autoFocus rows={2} className="input" placeholder="Причина (необязательно)" value={reason} onChange={(e) => setReason(e.target.value)} />
              <div className="grid grid-cols-2 gap-2"><button type="button" className="btn-ghost min-h-[52px]" onClick={() => setRejecting(false)}>Назад</button><button className="btn-danger min-h-[52px]" disabled={busy}>Отклонить</button></div>
            </form>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              <button type="button" className="btn-primary min-h-[56px] text-base" disabled={busy || cur.stale} onClick={() => act("decide", { decision: "approve", editedPayload: cur.editable.includes("when") ? { when: String((cur.payload as { when?: string }).when ?? "slot"), ...(cur.editable.includes("channels") ? { channels: (cur.payload as { channels?: string[] }).channels ?? ["instagram"] } : {}) } : undefined }, "Утверждено")}>Одобрить</button>
              {cur.entity ? <Link href={cur.entity.href} className="btn-ghost min-h-[56px] text-base">Править</Link> : <span />}
              <button type="button" className="btn-danger min-h-[56px] text-base" disabled={busy} onClick={() => setRejecting(true)}>Отклонить</button>
              <Drop label="Отложить" big>{(close) => (
                <>
                  <MenuItem onClick={() => { close(); act("snooze", { preset: "tomorrow" }, "Отложено до завтра"); }}>До завтра 9:00</MenuItem>
                  <MenuItem onClick={() => { close(); act("snooze", { preset: "monday" }, "Отложено до понедельника"); }}>До понедельника</MenuItem>
                </>
              )}</Drop>
            </div>
          )}
          <button type="button" className="btn-quiet min-h-[44px] w-full" onClick={next}>Пропустить</button>
        </div>
      )}
    </div>,
    document.body,
  );
}
