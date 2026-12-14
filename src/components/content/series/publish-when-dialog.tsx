"use client";
/**
 * Round 7 (14.12): ONE «Когда выпустить?» window for every post. The carousel had «Куда опубликовать» (Instagram / Facebook) and «Пост в
 * ленте / Сторис», the photo / story / Reels editor had only the time — two windows for the same step. Now both open this one, with the same
 * blocks in the same order and the same words:
 *
 *   «Выйдет: …» (a planned post) · «Серия: …» (one post of a series) · «Куда опубликовать» · «Как опубликовать» (only where the post can go
 *   either way — a carousel) · the margins warning · «Когда выйдет» (Один раз · Несколько дат · Повторять, the sticker of a story) ·
 *   the channels line «… Время — по Риге.» · the error · «Отмена» / «Одобрить и запланировать …» in the fixed footer.
 *
 * The caller says what «Одобрить» does (`onPlan`): the carousel saves its version, the editor saves its text first — the window is the same.
 */
import { useEffect, useState } from "react";
import clsx from "clsx";
import { t } from "@/i18n";
import { api, errorMessage } from "@/lib/api-client";
import { Dialog } from "@/components/ui/dialog";
import { WhenPicker, initialPlan, planCheck, confirmLabel, channelsNote, storyMargins, type WhenPlan } from "./when-picker";
import type { PublishTargets } from "@/lib/content/publish/targets";
import { fmtWhen } from "@/components/content/post-when";

export type PublishFormat = "feed" | "story";
export type PlanFn = (plan: WhenPlan, channels: string[], format: PublishFormat) => Promise<void>;

const NETWORK_NAME = { instagram: "Instagram", facebook: "Facebook", threads: "Threads" } as const;
/** The words under the button: «Пост выйдет сам в Instagram и Facebook.» from the ticked accounts (a manual one as `manual:<network>`). */
export const pickedChannels = (accounts: PublishTargets["accounts"], picked: ReadonlySet<string>): string[] =>
  accounts.filter((a) => picked.has(a.channel)).map((a) => (a.auto ? a.network : `manual:${a.network}`));

export function PublishWhenDialog({ open, onClose, postId, busy, blocked = false, planned, scheduledAt, slotAt, inSeries, seriesLine, sticker, slideFormat, error, onPlan, testid = "cw-plan" }: {
  open: boolean; onClose: () => void; postId: string; busy: boolean;
  /** Something must be fixed first (a carousel's stop-check): the main button stays off. */
  blocked?: boolean;
  planned: boolean; scheduledAt: string | null;
  /** The brand's nearest free time: the default moment when the post has no time of its own. */
  slotAt: string | null;
  /** The post already is one of a series: only «Один раз» (this post alone). */
  inSeries: boolean;
  /** «Серия: пн, ср 08:00» of that series. */
  seriesLine?: string | null;
  sticker: { link?: string; note?: string } | null;
  /** The slide shape («4:5», «1:1», «9:16»): a 4:5 / 1:1 carousel sent as a story is warned about the margins. */
  slideFormat?: string;
  /** A message of the caller (the editor's save failed…), shown above the buttons. */
  error?: string | null;
  onPlan: PlanFn;
  testid?: string;
}) {
  const [plan, setPlan] = useState<WhenPlan>(() => initialPlan(scheduledAt, sticker, slotAt));
  const check = planCheck(plan);
  const [format, setFormat] = useState<PublishFormat>("feed");
  const [data, setData] = useState<PublishTargets | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setErr(null);
    api<PublishTargets>(`/api/posts/${postId}/targets?format=${format}`)
      .then((r) => { setData(r); if (r.format !== format) setFormat(r.format); setPicked(new Set(r.accounts.filter((a) => a.checked).map((a) => a.channel))); })
      .catch((e) => setErr(errorMessage(e)));
  }, [open, postId, format]);
  const story = format === "story";
  return (
    <Dialog open={open} onClose={onClose} title={t("content.cw.publishTitle")} description={data?.storyOnly && slideFormat === "9:16" ? t("content.cfmt.storyNote") : t("content.editor.schedDescr")}
      footer={
        // «Отмена» and the main button always share one row (a long «… на пт 18 дек, 18:00» wraps inside its button)
        <div className="flex w-full items-stretch justify-end gap-2" data-testid="publish-footer">
          <button type="button" className="btn-ghost shrink-0" disabled={busy} onClick={onClose} data-testid={`${testid}-cancel`}>{t("series.cancel")}</button>
          <button type="button" className="btn-primary h-auto min-w-0 whitespace-normal text-balance" disabled={busy || !check.n || !!check.problem || blocked || !data || !picked.size}
            onClick={() => void onPlan(plan, data ? pickedChannels(data.accounts, picked) : [], format)} data-testid={testid}>{confirmLabel(check.n, check.first)}</button>
        </div>
      }>
      <div className="space-y-4" data-testid="publish-time">
        {planned && scheduledAt && <p className="text-sm font-bold" data-testid="when-planned">{t("content.editor.vyydet", { when: fmtWhen(scheduledAt) })}</p>}
        {seriesLine && <p className="text-sm" data-testid="in-series">{t("series.inSeries", { label: seriesLine })}</p>}
        <div>
          <span className="label">{t("content.pub.where")}</span>
          {!data && !err && <p className="text-sm text-muted" role="status">{t("content.pub.loading")}</p>}
          {err && <p role="alert" className="text-sm text-bad-text">{err}</p>}
          {data && (
            <ul className="space-y-1.5" data-testid="pub-accounts">
              {data.accounts.map((a) => (
                <li key={a.channel}>
                  <label className="flex min-h-[44px] cursor-pointer items-start gap-3 rounded-xl border border-line px-3 py-2">
                    <input type="checkbox" className="mt-1 h-5 w-5" checked={picked.has(a.channel)} onChange={(e) => setPicked((x) => { const n = new Set(x); if (e.target.checked) n.add(a.channel); else n.delete(a.channel); return n; })} />
                    <span className="min-w-0 flex-1 text-sm">
                      <b>{NETWORK_NAME[a.network]}</b>{a.handle ? <span className="text-muted"> · {a.handle}</span> : null}
                      <span className={clsx("block text-xs", a.auto ? "text-ok-text" : "text-warn-text")}>{a.auto ? t("content.pub.auto") : t("content.pub.manual", { why: a.note ?? "" })}</span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )}
        </div>
        {/* «Как опубликовать» only where it means something: a carousel can go to the feed or as stories; a story, a photo and a Reels cannot choose */}
        {data?.formatChoice && (
          <div data-testid="pub-format">
            <span className="label" id="pub-fmt">{t("content.pub.format")}</span>
            <div className="inline-flex rounded-xl border border-line bg-stone-2 p-1" role="radiogroup" aria-labelledby="pub-fmt">
              {(["feed", "story"] as const).map((f) => (
                <button key={f} type="button" role="radio" aria-checked={format === f} onClick={() => setFormat(f)}
                  className={clsx("min-h-[40px] rounded-lg px-4 text-sm font-semibold", format === f ? "bg-white text-ink shadow-sm" : "text-muted")}>{f === "feed" ? t("content.pub.feed") : t("content.pub.story")}</button>
              ))}
            </div>
            {storyMargins(format, slideFormat) && <p className="mt-2 text-sm text-warn-text" role="note" data-testid="story-margins">{t("content.pub.storyMargins", { ratio: slideFormat ?? "4:5" })}</p>}
          </div>
        )}
        {/* the sticker block is there only for a story (the footer is fixed, so nothing moves the buttons) */}
        <WhenPicker plan={plan} setPlan={setPlan} allowSeries={!inSeries} story={story} disabled={busy} slotAt={slotAt} />
        {data && <p className="min-h-[2.5rem] text-sm text-ink-2" data-testid="when-channels">{channelsNote(pickedChannels(data.accounts, picked), { sticker: story && plan.sticker.on })} {t("content.cw.publishNote")}</p>}
        {error && <p role="alert" className="text-sm font-semibold text-bad-text">{error}</p>}
      </div>
    </Dialog>
  );
}
