"use client";
import { useRef, useState } from "react";

/** Before moving an order: preview the client message and choose whether to send it. */
export function useStageDialog() {
  const [state, setState] = useState<null | { stage: string; label: string; text: string; loading: boolean }>(null);
  const resolver = useRef<(v: Record<string, unknown> | null) => void>(() => {});
  const ask = async (orderId: string, stage: string, label: string) => {
    setState({ stage, label, text: "", loading: true });
    const r = await fetch(`/api/orders/${orderId}?stage=${stage}`).then((x) => x.json()).catch(() => ({ text: null }));
    if (!r.text) { setState(null); return {}; } // no template for this stage: just move
    setState({ stage, label, text: r.text as string, loading: false });
    return new Promise<Record<string, unknown> | null>((res) => { resolver.current = res; });
  };
  const close = (v: Record<string, unknown> | null) => { resolver.current(v); setState(null); };
  const dialog = state && !state.loading ? (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-ink/30 p-4 sm:items-center" onClick={() => close(null)}>
      <div role="dialog" aria-labelledby="stage-dlg" className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-pop" onClick={(e) => e.stopPropagation()}>
        <h2 id="stage-dlg" className="text-lg font-semibold">Этап «{state.label}»</h2>
        <p className="mt-1 text-sm text-muted">Клиенту уйдёт сообщение в WhatsApp (или в канал, где он писал). Текст можно поправить.</p>
        <textarea rows={4} className="input mt-4" value={state.text} onChange={(e) => setState({ ...state, text: e.target.value })} />
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <button className="btn-quiet" onClick={() => close(null)}>Отмена</button>
          <button className="btn-ghost" onClick={() => close({ notify: false })}>Без сообщения</button>
          <button className="btn-primary" onClick={() => close({ notify: true, text: state.text })}>Перенести и отправить</button>
        </div>
      </div>
    </div>
  ) : null;
  return { ask, dialog };
}
