"use client";
/**
 * Creation screen of a carousel (SA carousel-studio «gen-live» / «Остановлено» / error screens): four stages, a progress bar with the
 * percent, the ETA hint that grows with time, «Перерисовываем один слайд», «Остановить?» asked in place (the «Да» button arms after
 * a short pause so a double click never stops it), the «Остановлено» screen and a plain error screen with the next step.
 * Closing the tab does not stop anything: the work runs on the server and this page finds it again.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import clsx from "clsx";
import { t } from "@/i18n";
import { stageLabel, etaLabel, errorHintLabel } from "./labels";
import { etaKind, errorHintKind, type GenProgress } from "@/lib/content/carousel/progress";
import { formatAspect, type CanvasFormat } from "@/lib/content/carousel/format";

/** SA useArmedConfirm: the «Yes» of an in-place question accepts a click only after it has been on screen for a moment. */
export const CONFIRM_ARM_MS = 450;
export function useArmedConfirm(key: string | null, delay = CONFIRM_ARM_MS): boolean {
  const [armed, setArmed] = useState<string | null>(null);
  useEffect(() => {
    if (key === null) return;
    const timer = setTimeout(() => setArmed(key), delay);
    return () => { clearTimeout(timer); setArmed(null); };
  }, [key, delay]);
  return key !== null && armed === key;
}

const STAGES = [0, 1, 2, 3] as const;

export function GenerationLive({ progress, format, busy, onStop, compact }: { progress: GenProgress; format: CanvasFormat; busy: boolean; onStop: () => void; compact?: boolean }) {
  const [confirming, setConfirming] = useState(false);
  const armed = useArmedConfirm(confirming ? "stop" : null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const i = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(i); }, []);
  const elapsed = progress.startedAt ? Math.max(0, now - progress.startedAt) : 0;
  const eta = etaKind(elapsed);
  return (
    <section className={clsx("card", compact ? "p-4" : "grid gap-6 p-5 md:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)] md:p-8")} aria-live="polite" data-testid="gen-live">
      <div className="space-y-4">
        <p className="flex items-center gap-2 text-sm font-semibold text-primary">
          <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-primary border-t-transparent" aria-hidden />{stageLabel(progress.stage)}
        </p>
        <h2 className={compact ? "h2" : "h1"}>{compact ? t("content.gen.titleRevision") : t("content.gen.title")}</h2>
        <p className="text-sm text-muted" data-testid="gen-eta">{etaLabel(eta)}</p>
        {eta === "long" && <Link href="/content/library" className="btn-ghost inline-flex">{t("content.gen.openLibrary")}</Link>}
        {progress.redraw && <p className="text-sm" role="status" data-testid="gen-redraw">{t("content.gen.redraw")}</p>}
        <ol className="space-y-2" aria-label={t("content.gen.stages")}>
          {STAGES.map((k, i) => {
            const state = i < progress.stage ? "done" : i === progress.stage ? "active" : "todo";
            return (
              <li key={k} data-state={state} aria-current={state === "active" ? "step" : undefined} className={clsx("flex items-center gap-2 text-sm", state === "todo" ? "text-muted" : "text-ink", state === "active" && "font-semibold")}>
                <span aria-hidden className={clsx("grid h-5 w-5 place-items-center rounded-full border text-micro", state === "done" ? "border-ok bg-ok text-white" : state === "active" ? "border-primary" : "border-line")}>{state === "done" ? "✓" : ""}</span>{stageLabel(i)}
              </li>
            );
          })}
        </ol>
        <div className="h-2 overflow-hidden rounded-full bg-primary/15" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress.percent} aria-label={t("content.gen.title")}>
          <div className="h-full rounded-full bg-primary transition-[width] duration-700" style={{ width: `${progress.percent}%` }} />
        </div>
        <div className="text-sm font-semibold tabular-nums" data-testid="gen-percent">{progress.percent}%</div>
        {confirming ? (
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t("content.gen.stopAsk")}>
            <span className="text-sm font-semibold">{t("content.gen.stopAsk")}</span>
            <button type="button" className="btn-ghost" onClick={() => setConfirming(false)} autoFocus>{t("content.gen.keepGoing")}</button>
            <button type="button" className="btn-danger" disabled={busy || !armed} onClick={() => { onStop(); setConfirming(false); }} data-testid="gen-stop-yes">{t("content.gen.stopYes")}</button>
          </div>
        ) : (
          <button type="button" className="btn-ghost" disabled={busy} onClick={() => setConfirming(true)} data-testid="gen-stop">{busy ? t("content.gen.stopping") : t("content.gen.stop")}</button>
        )}
      </div>
      {!compact && (
        <div className="grid grid-cols-2 gap-2 self-start" aria-hidden>
          {[0, 1, 2, 3].map((i) => <span key={i} className="animate-pulse rounded-xl bg-stone-2" style={{ aspectRatio: formatAspect(format), animationDelay: `${i * 160}ms` }} />)}
        </div>
      )}
    </section>
  );
}

/** «Остановлено» (SA): the request is saved; «Создать заново» starts it again. */
export function GenerationStopped({ postId, request, busy, onRestart, back }: { postId: string; request: string; busy: boolean; onRestart: () => void; back: { href: string; label: string } }) {
  return (
    <section className="card mx-auto max-w-2xl space-y-4 p-6 text-center" data-testid="gen-stopped">
      <div className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-stone-2 text-xl" aria-hidden>⦸</div>
      <h2 className="h1">{t("content.gen.stopped")}</h2>
      <p role="status" className="text-muted">{t("content.gen.stoppedText")}</p>
      {request && <details className="text-left text-sm"><summary className="cursor-pointer font-semibold">{t("content.gen.yourRequest")}</summary><p className="mt-1 whitespace-pre-wrap text-ink-2">{request}</p></details>}
      <div className="flex flex-col justify-center gap-2 sm:flex-row">
        <button type="button" className="btn-primary" disabled={busy} onClick={onRestart} data-testid="gen-restart">{t("content.gen.createAgain")}</button>
        <Link href={`/content/studio?format=carousel&again=${postId}`} className="btn-ghost" data-testid="gen-edit-request">{t("content.gen.editRequest")}</Link>
        <Link href={back.href} className="btn-ghost">{back.label}</Link>
      </div>
    </section>
  );
}

/** Error screen (SA): one heading, the reason in a red box only when it adds something, the next step by the kind of failure. */
export function GenerationFailed({ postId, error, busy, onRestart }: { postId: string; error: string; busy: boolean; onRestart: () => void }) {
  const kind = errorHintKind(error);
  return (
    <section className="card mx-auto max-w-2xl space-y-4 p-6 text-center" data-testid="gen-failed">
      <div className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-bad/10 text-xl text-bad-text" aria-hidden>!</div>
      <h2 className="h1">{t("content.gen.failed")}</h2>
      <p role="alert" className="mx-auto max-w-lg rounded-lg border border-bad/30 bg-bad/5 p-3 text-sm text-bad-text">
        {error}{kind && <><br />{errorHintLabel(kind)}</>}
      </p>
      {kind === "limit" && <Link href="/autopilot/ai" className="btn-ghost inline-flex" data-testid="gen-raise-limit">{t("content.gen.raiseLimit")}</Link>}
      <div className="flex flex-col justify-center gap-2 sm:flex-row">
        <button type="button" className="btn-primary" disabled={busy} onClick={onRestart}>{t("content.gen.createAgain")}</button>
        <Link href={`/content/studio?format=carousel&again=${postId}`} className="btn-ghost" data-testid="gen-edit-request">{t("content.gen.editRequest")}</Link>
        <Link href="/content/library" className="btn-ghost">{t("content.gen.openLibrary")}</Link>
      </div>
    </section>
  );
}
