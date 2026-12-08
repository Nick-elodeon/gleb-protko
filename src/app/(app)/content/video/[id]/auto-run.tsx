"use client";
/**
 * The automatic montage as one dialog over the editor — port of SA `montage-editor.tsx` `auto-run` (07.12 WP9): steps (speech →
 * genre → montage → render) with the live detail of the running one, «Свернуть» while it runs; the result screen with the player of
 * the rendered reel, its length and size, the montage scores, «Скачать», «Открыть в редакторе», «Переделать с пожеланием», where the
 * reel is kept (project → post) and the brand style suggestion; the failure screen with «Повторить» and «Открыть редактор».
 * Esc closes it once nothing runs (SA). The panel's look (card, btn-*, chip), not SA's.
 */
import { useState, type ReactNode } from "react";
import { Icon } from "@/components/ui";
import { autoRunSteps, type AutoPhase } from "@/lib/video-editor/editor-ui";
import { genreName } from "@/lib/montage/genre-copy";
import type { MontageGenre } from "@/lib/montage/claude/plan";
import { currentLocale, t as tl } from "@/i18n";
import { clock } from "./util";

export function AutoRunDialog({ title, words, asrBusy, waitWords, montage, render, detail, genre, error, result, scores, suggest, onHide, onStop, onRetry, onRedo, onOpenPublish, noSpeech, onNoSpeechRun }: {
  /** the video has no speech (08.12): «Смонтировать без титров» or «Открыть редактор», never a montage error */
  noSpeech?: boolean; onNoSpeechRun?: () => void;
  title: string; words: number; asrBusy: boolean; waitWords: boolean; montage: AutoPhase; render: AutoPhase;
  /** the running step's live text (SA `detail`) */
  detail: string; genre?: MontageGenre; error: string;
  result: { url: string; seconds: number | null; bytes: number | null; saved: boolean; uploading: boolean } | null;
  scores: ReactNode; suggest: ReactNode;
  onHide: () => void; /** SA «Остановить» (stopAuto): stops recognition and the render, closes */ onStop: () => void; onRetry: () => void; onRedo: (wish: string) => void; onOpenPublish: () => void;
}) {
  const { steps, overall } = autoRunSteps({ words, asrBusy, waitWords, montage, render });
  const [wish, setWish] = useState("");
  const lang = currentLocale() === "lv" ? "lv" : "ru";
  const label: Record<string, string> = {
    speech: tl("montage.autoRun.stepSpeech"), montage: tl("montage.autoRun.stepMontage"), render: tl("montage.autoRun.stepRender"),
    genre: genre ? tl("montage.autoRun.stepGenreIs", { genre: genreName(lang, genre) }) : tl("montage.autoRun.stepGenre"),
  };
  const done = overall === "done" && result;
  return (
    <section className="ed-modal" role="dialog" aria-modal="true" aria-labelledby="auto-run-title" data-testid="auto-run" data-step={overall} tabIndex={-1}
      ref={(n) => { if (n && !n.contains(document.activeElement)) n.focus({ preventScroll: true }); }}
      onKeyDown={(e) => { if (e.key === "Escape" && overall !== "running") { e.preventDefault(); e.stopPropagation(); onHide(); } }}>
      <div className="card flex flex-col gap-3 p-6 shadow-pop" style={{ width: "min(560px, 100%)" }}>
        {noSpeech && !done ? <>
          <h2 id="auto-run-title" className="h2">{tl("montage.speech.silentTitle")}</h2>
          <p className="text-sm" role="alert" data-testid="auto-no-speech">{tl("montage.speech.silentMontage")}</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <button type="button" className="btn-primary min-h-[48px] justify-center" onClick={onNoSpeechRun} data-testid="auto-no-speech-run">{tl("montage.speech.runWithout")}</button>
            <button type="button" className="btn-ghost min-h-[48px] justify-center" onClick={onHide} data-testid="auto-no-speech-editor">{tl("montage.autoRun.openEditor")}</button>
          </div>
        </> : done ? <>
          <h2 id="auto-run-title" className="h2">{tl("montage.autoRun.done")}</h2>
          <video className="mx-auto max-h-[min(56vh,560px)] max-w-full rounded-lg bg-ink" src={result.url} controls playsInline autoPlay muted data-testid="auto-result" />
          <p className="text-sm text-muted">{result.seconds ? clock(result.seconds) : "—"}{result.bytes ? ` · ${(result.bytes / 1e6).toFixed(1)} ${tl("montage.autoRun.mb")}` : ""}</p>
          {scores}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <a className="btn-primary min-h-[48px] justify-center" href={result.url} download={`${title || "video"}.mp4`} data-testid="auto-download">{tl("montage.autoRun.download")}</a>
            <button type="button" className="btn-ghost min-h-[48px] justify-center" onClick={onHide} data-testid="auto-edit">{tl("montage.autoRun.edit")}</button>
          </div>
          <p className="text-sm" role="status" data-testid="auto-saved">{result.uploading ? tl("montage.autoRun.saving") : result.saved ? tl("montage.autoRun.saved") : tl("montage.autoRun.notSaved")}
            {" "}<button type="button" className="btn-quiet !min-h-0 !px-1 underline" onClick={onOpenPublish}>{tl("montage.autoRun.toPost")}</button></p>
          <details className="rounded-lg border border-line p-3" data-testid="auto-redo">
            <summary className="cursor-pointer text-sm font-semibold text-muted">{tl("montage.autoRun.redo")}</summary>
            <label className="mt-2 block"><span className="label">{tl("montage.autoRun.redoLabel")}</span>
              <textarea className="input" rows={2} maxLength={1000} value={wish} onChange={(e) => setWish(e.target.value)} placeholder={tl("montage.autoRun.redoPlaceholder")} data-testid="auto-redo-text" /></label>
            <button type="button" className="btn-ghost mt-2" disabled={!wish.trim()} onClick={() => { onRedo(wish.trim()); setWish(""); }} data-testid="auto-redo-go">{tl("montage.autoRun.redoGo")}</button>
          </details>
          {suggest}
        </> : overall === "failed" ? <>
          <h2 id="auto-run-title" className="h2">{tl("montage.autoRun.failed")}</h2>
          <p className="text-sm text-bad-text" role="alert">{error || tl("montage.autoRun.failedHint")}</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <button type="button" className="btn-primary min-h-[48px] justify-center" onClick={onRetry} data-testid="auto-retry">{tl("montage.autoRun.retry")}</button>
            <button type="button" className="btn-ghost min-h-[48px] justify-center" onClick={onHide}>{tl("montage.autoRun.openEditor")}</button>
          </div>
        </> : <>
          <h2 id="auto-run-title" className="h2">{tl("montage.autoRun.title")}</h2>
          <p className="truncate text-sm text-muted">{title}</p>
          <ol className="my-2 flex flex-col gap-3" data-testid="auto-steps">
            {steps.map((st) => (
              <li key={st.id} data-state={st.state} className={st.state === "wait" ? "flex items-start gap-3 text-muted" : "flex items-start gap-3"}>
                <span aria-hidden="true" className={st.state === "done" ? "grid h-6 w-6 flex-none place-items-center rounded-full bg-ok text-white" : st.state === "now" ? "grid h-6 w-6 flex-none place-items-center rounded-full border-2 border-ink" : "grid h-6 w-6 flex-none place-items-center rounded-full border border-field-line"}>
                  {st.state === "done" ? <Icon name="check" className="h-3.5 w-3.5" /> : st.state === "now" ? <span className="h-2 w-2 animate-pulse rounded-full bg-ink" /> : null}
                </span>
                <span className="flex min-w-0 flex-col gap-0.5"><b className="font-semibold">{label[st.id]}</b>{st.state === "now" && detail.trim() && <small className="text-xs text-muted" role="status">{detail}</small>}</span>
              </li>
            ))}
          </ol>
          <p className="text-xs text-muted">{tl("montage.autoRun.keepTab")}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-ghost" onClick={onStop} data-testid="auto-cancel">{tl("montage.autoRun.stop")}</button>
            <button type="button" className="btn-quiet" onClick={onHide} data-testid="auto-hide">{tl("montage.autoRun.hide")}</button>
          </div>
        </>}
      </div>
    </section>
  );
}
