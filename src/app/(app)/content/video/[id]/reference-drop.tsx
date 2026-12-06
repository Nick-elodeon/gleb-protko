"use client";
/**
 * SA MG6 «Есть пример, как надо?» (components/montage/use-montage-reference.ts + reference-drop.tsx, copied 07.12) with the panel's components.
 * The example file is read through an object URL in this browser (rhythm from small frames, how loud the sound is); only the numbers and at
 * most six small stills go to POST /api/video/projects/[id]/reference, which answers with the skeleton. A pasted link is never opened.
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import clsx from "clsx";
import { api } from "@/lib/api-client";
import type { EntryLanguage } from "@/lib/montage/entry-language";
import { measuredFrom, checkReferenceFile, referenceRequestBody, readReferenceSpeech, readReferenceFrames, ReferenceReadError } from "@/lib/montage/reference-browser";
import { isForeignLink, sanitizeSkeleton, type ReferenceReport, type ReferenceSkeleton } from "@/lib/montage/reference-skeleton";
import { referenceText, reportLines, skeletonSummary } from "@/lib/montage/reference-copy";

export type ReferenceStatus = "idle" | "reading" | "listening" | "looking" | "ready" | "error";
export type ReferenceProblem = "link" | "notVideo" | "tooLong" | "failed" | null;

export function useMontageReference({ enabled, projectId }: { enabled: boolean; projectId: string }) {
  const [status, setStatus] = useState<ReferenceStatus>("idle");
  const [skeleton, setSkeleton] = useState<ReferenceSkeleton | null>(null);
  const [partial, setPartial] = useState(false);
  const [noSpeech, setNoSpeech] = useState(false);
  const [problem, setProblem] = useState<ReferenceProblem>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [rights, setRights] = useState(false);
  const pending = useRef<File | null>(null);
  const abort = useRef<AbortController | null>(null);

  const reset = useCallback(() => { abort.current?.abort(); abort.current = null; pending.current = null; setStatus("idle"); setSkeleton(null); setPartial(false); setNoSpeech(false); setProblem(null); setFileName(null); }, []);

  const analyse = useCallback(async (file: File) => {
    if (!enabled) return;
    abort.current?.abort();
    const controller = new AbortController(); abort.current = controller;
    setProblem(null); setSkeleton(null); setPartial(false); setNoSpeech(false); setFileName(file.name); setStatus("reading");
    const url = URL.createObjectURL(file);
    try {
      const frames = await readReferenceFrames(url, controller.signal);
      // the sound: only how much of it is loud, from the first 30 s, in small chunks that give the page a turn (SA: no recogniser, it froze the tab)
      const speechRatio = await readReferenceSpeech(file, controller.signal);
      setStatus("looking");
      const measured = measuredFrom(frames, speechRatio);
      const { brandId: _b, ...body } = referenceRequestBody("", measured, frames.stills);
      void _b;
      const answer = await api<{ enabled?: boolean; skeleton?: unknown; partial?: boolean }>(`/api/video/projects/${projectId}/reference`, { method: "POST", body, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]) });
      const built = answer?.enabled !== false ? sanitizeSkeleton(answer?.skeleton) : null;
      if (!built) throw new ReferenceReadError("UNREADABLE");
      setSkeleton(built); setPartial(Boolean(answer?.partial)); setNoSpeech(speechRatio === null); setStatus("ready");
    } catch (error) {
      if (controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) return;
      setProblem(error instanceof ReferenceReadError && error.code === "TOO_LONG" ? "tooLong" : "failed"); setStatus("error"); setSkeleton(null);
    } finally { URL.revokeObjectURL(url); }
  }, [enabled, projectId]);

  /** a file arrives: it is analysed at once if the permission is ticked, otherwise it waits for the tick */
  const onFile = useCallback((file: File) => {
    const bad = checkReferenceFile(file);
    if (bad) { setProblem(bad === "NOT_VIDEO" ? "notVideo" : "failed"); return; }
    setProblem(null); setFileName(file.name);
    if (!rights) { pending.current = file; setStatus("idle"); return; }
    void analyse(file);
  }, [rights, analyse]);
  const onRights = useCallback((value: boolean) => { setRights(value); if (!value) reset(); }, [reset]);
  useEffect(() => {
    if (!rights || !pending.current) return;
    const file = pending.current; pending.current = null;
    void analyse(file);
  }, [rights, analyse]);
  useEffect(() => () => abort.current?.abort(), []);
  const onLink = useCallback(() => { setProblem("link"); }, []);
  return { status, skeleton: enabled && status === "ready" ? skeleton : null, partial, noSpeech, problem, fileName, rights, onRights, onFile, onLink, onRemove: reset };
}

export function ReferenceDrop({ language, r }: { language: EntryLanguage; r: ReturnType<typeof useMontageReference> }) {
  const [over, setOver] = useState(false);
  const id = useId();
  const busy = r.status === "reading" || r.status === "listening" || r.status === "looking";
  const phase = r.status === "listening" ? referenceText(language, "listening") : r.status === "looking" ? referenceText(language, "looking") : referenceText(language, "reading");
  const pending = Boolean(r.fileName) && !r.rights && r.status === "idle";
  function handleDrop(event: React.DragEvent) {
    event.preventDefault(); setOver(false);
    const file = event.dataTransfer.files[0];
    if (file) { r.onFile(file); return; }
    const text = event.dataTransfer.getData("text/uri-list") || event.dataTransfer.getData("text/plain");
    if (text && isForeignLink(text)) r.onLink();
  }
  return (
    <section className="space-y-2 rounded-xl border border-line p-3" data-testid="reference-drop" data-status={r.status}
      onPaste={(e) => { const text = e.clipboardData.getData("text"); if (text && isForeignLink(text)) { e.preventDefault(); r.onLink(); } }}>
      <h4 className="text-sm font-semibold">{referenceText(language, "title")}</h4>
      <p className="text-xs text-muted">{referenceText(language, "hint")}</p>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={r.rights} onChange={(e) => r.onRights(e.target.checked)} data-testid="reference-drop-rights" /><span>{referenceText(language, "rights")}</span></label>
      {r.status === "ready" && r.skeleton ? (
        <div role="status" className="space-y-1 text-sm" data-testid="reference-drop-ready">
          <p><b>{referenceText(language, "ready")}</b>{r.fileName ? ` · ${r.fileName}` : ""}</p>
          <p className="text-xs">{referenceText(language, "summary")}: {skeletonSummary(language, r.skeleton)}</p>
          {r.partial && <p className="text-xs text-muted">{referenceText(language, "partial")}</p>}
          {r.noSpeech && <p className="text-xs text-muted">{referenceText(language, "noSpeech")}</p>}
          <button type="button" className="btn-ghost !min-h-[32px] !px-2 text-xs" onClick={r.onRemove} data-testid="reference-drop-remove">{referenceText(language, "remove")}</button>
        </div>
      ) : busy ? (
        <p role="status" className="flex items-center gap-2 text-sm">{phase} <button type="button" className="btn-ghost !min-h-[32px] !px-2 text-xs" onClick={r.onRemove}>{referenceText(language, "cancel")}</button></p>
      ) : (
        <label htmlFor={id} className={clsx("flex cursor-pointer flex-col items-center gap-1 rounded-lg border-2 border-dashed px-3 py-4 text-center text-sm", over ? "border-primary bg-primary/5" : "border-line")}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={handleDrop}>
          <input id={id} type="file" accept="video/*" hidden data-testid="reference-drop-input" onChange={(e) => { const f = e.target.files?.[0]; if (f) r.onFile(f); e.target.value = ""; }} />
          <b>{referenceText(language, "drop")}</b><span className="text-xs text-muted">{referenceText(language, "stays")}</span>
        </label>
      )}
      {pending && <p role="status" className="text-xs text-muted" data-testid="reference-drop-pending">{referenceText(language, "needRights")}</p>}
      {r.problem && <p role="alert" className="text-sm text-bad-text" data-testid="reference-drop-problem">{referenceText(language, r.problem)}</p>}
    </section>
  );
}

/** Under the finished plan: the likeness number and one line per trait, each saying whether it was applied (SA ReferenceApplied). */
export function ReferenceApplied({ language, report }: { language: EntryLanguage; report: ReferenceReport }) {
  return (
    <section className="space-y-1 text-sm" data-testid="reference-applied">
      <h4 className="font-semibold">{referenceText(language, "appliedTitle")}</h4>
      {report.similarity !== null && <p className="text-xs">{referenceText(language, "similarity")}: <b className="tabular-nums">{report.similarity}</b> · {referenceText(language, "similarityKind")}</p>}
      <ul className="list-disc pl-4 text-xs">{reportLines(language, report).map((line, i) => <li key={report.traits[i].key} data-trait={report.traits[i].key} data-status={report.traits[i].status}>{line}</li>)}</ul>
    </section>
  );
}
