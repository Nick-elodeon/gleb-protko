"use client";
/**
 * «Когда выйдет» in the post page of a photo / story / Reels (stage 2): the picker and its one confirm button «Одобрить и запланировать (n)».
 * «Один раз» goes the usual way (the editor's own approve); «Несколько дат» / «Повторять» make a series from this post.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { t as tl } from "@/i18n";
import { api, errorMessage } from "@/lib/api-client";
import { WhenPicker, initialPlan, planCheck, planSpec, confirmLabel, channelsNote, stickerOf, type WhenPlan } from "./when-picker";
import { seriesLabel } from "./series-text";
import type { CalendarSeries } from "@/lib/content/cal/types";

export function EditorWhen({ postId, story, scheduledAt, slotAt = null, channels = ["instagram"], series, sticker, disabled, prepare, approveOnce, onMessage, onCancel }: {
  postId: string; story: boolean; scheduledAt: string | null;
  /** The brand's nearest free time (`nextSlot`): the default moment when the post has no planned time of its own. */
  slotAt?: string | null;
  /** Where the post goes (`instagram`, `manual:facebook`, …): the line under the button says it in words. */
  channels?: string[];
  onCancel: () => void;
  /** The series this post already belongs to: then only «Один раз» (this post alone) is offered. */
  series: Omit<CalendarSeries, "date"> | null;
  sticker: { link?: string; note?: string } | null;
  disabled: boolean;
  /** Save unsaved edits first; false = stop. */
  prepare: () => Promise<boolean>;
  approveOnce: (when: string) => Promise<void>;
  onMessage: (m: { ok: boolean; text: string }) => void;
}) {
  const router = useRouter();
  const [plan, setPlan] = useState<WhenPlan>(() => initialPlan(scheduledAt, sticker, slotAt));
  const [busy, setBusy] = useState(false);
  const check = planCheck(plan);
  const go = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (!(await prepare())) return;
      const want = story ? stickerOf(plan.sticker) : null;
      const spec = planSpec(plan);
      if (spec) {
        const r = await api<{ created: number }>(`/api/posts/${postId}/series`, { method: "POST", body: { action: "create", spec, approve: true, ...(story ? { storySticker: want } : {}) } });
        onMessage({ ok: true, text: tl("series.done", { n: r.created }) });
        router.refresh();
        return;
      }
      if (story && JSON.stringify(want) !== JSON.stringify(sticker ?? null)) await api(`/api/posts/${postId}`, { method: "PATCH", body: { storySticker: want } });
      await approveOnce(plan.when!);
    } catch (e) {
      onMessage({ ok: false, text: errorMessage(e) });
    } finally { setBusy(false); }
  };
  return (
    <div className="w-full space-y-3" data-testid="editor-when">
      {series && <p className="text-sm" data-testid="in-series">{tl("series.inSeries", { label: seriesLabel(series) })}</p>}
      <WhenPicker plan={plan} setPlan={setPlan} allowSeries={!series} story={story} disabled={disabled || busy} slotAt={slotAt} />
      <p className="min-h-[2.5rem] text-sm text-ink-2" data-testid="when-channels">{channelsNote(channels, { sticker: !!story && plan.sticker.on })}</p>
      {/* round 3: «Отмена» and the main button always share one row; round 6: the row sticks to the bottom of the dialog's scrolling
          body — on a ~780 px screen the buttons stay on screen while the dates / the sticker fields scroll above them */}
      <div className="sticky bottom-0 z-10 -mx-5 -mb-4 flex items-stretch justify-end gap-2 border-t border-line bg-white px-5 py-3" data-testid="publish-footer">
        <button type="button" className="btn-ghost shrink-0" disabled={busy} onClick={onCancel} data-testid="editor-plan-cancel">{tl("series.cancel")}</button>
        <button type="button" className="btn-primary h-auto min-w-0 whitespace-normal text-balance" disabled={disabled || busy || !check.n || !!check.problem} onClick={() => void go()} data-testid="editor-plan">{confirmLabel(check.n, check.first)}</button>
      </div>
    </div>
  );
}
