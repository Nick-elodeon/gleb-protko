"use client";
/**
 * «Помощник» of the estimate (replaces «Смета из описания» and «Что не так?»): a chat panel. History, a field «Что добавить,
 * убрать, поменять…», up to 4 sketch photos (camera / files), Enter sends. The answer is a proposal card: what will change
 * (the total before → after, the changes by window, «Проверьте: …», «Заодно:»), «Запомнить для всех смет» when a rule is offered,
 * «Применить» / «Не надо» always in view. Nothing changes in the estimate until «Применить» (never by itself); then the changed cells
 * light up, «Применено N изменений · Отменить» — one undo step for the whole apply (Ctrl/⌘+Z too).
 *
 * API: src/lib/estimates/assistant-types.ts. Photos are uploaded as soon as they are picked (POST /api/estimates/[id]/images)
 * and go with the message as their ids; their previews come from GET /api/estimates/[id]/images/[imageId].
 */
import { useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { api, ApiError } from "@/lib/api-client";
import { fmtMoney } from "@/lib/money";
import type { EstimateDoc } from "@/lib/estimates/types";
import { ASSISTANT_MAX_IMAGES, ASSISTANT_MAX_TEXT, type AssistantApplyResponse, type AssistantChange, type AssistantHistoryItem, type AssistantHistoryResponse, type AssistantImage, type AssistantProposal, type AssistantProposalStatus, type AssistantProposeResponse } from "@/lib/estimates/assistant-types";
import { useToast } from "@/components/ui/toast";
import { Panel } from "./rail";
import { MicButton, useDictation } from "@/components/ui/mic-button";
import { t } from "@/i18n";

const eur = (c: number) => fmtMoney(c, { decimals: "always" });

/** The server has no such action yet (an older build): one clear sentence instead of a validation error. */
export const isMissingAction = (e: unknown) => e instanceof ApiError && (e.status === 404 || e.status === 405 || e.status === 501 || (e.status === 400 && !!e.issues?.some((i) => i.path?.includes("action"))));

type Pending = { key: string; preview: string; id: string | null };
/** What is typed / attached but not sent: lives in the editor, so closing the panel (to look at «Вопросы») loses nothing. */
export type AssistantDraft = { text: string; photos: Pending[] };
export const newAssistantDraft = (): AssistantDraft => ({ text: "", photos: [] });

export function AssistantPanel({ estimateId, empty, onClose, getRev, flush, onApplied, onUndoApply, onStale, learned, onReparse, incoming, onIncomingTaken, canRules = false, draft: draftProp }: {
  estimateId: string; empty: boolean; onClose: () => void;
  /** Owner / estimator: «Применить для всех новых смет» of a method or a number. */
  canRules?: boolean;
  getRev: () => number; flush: () => Promise<void>;
  /** The applied estimate: the editor takes it (one undo step), highlights what changed and offers «Отменить». */
  onApplied: (e: { doc: EstimateDoc; rev: number }, p: AssistantProposal) => void;
  /** «Применено · Отменить» on the card: undoes the apply while nothing was changed after it; false — it was. */
  onUndoApply: () => boolean;
  /** 409: the estimate changed meanwhile — the editor reloads it. */
  onStale: () => Promise<void>;
  learned: { rules: string[]; hasText: boolean }; onReparse: () => void;
  /** Photos dropped on the estimate («Перетащите фото»): attached here; `send` — also asked right away with a default request (the empty estimate's drop zone). */
  incoming?: { files: File[]; send: boolean } | null; onIncomingTaken?: () => void;
  /** The unsent text and photos, kept by the editor across panel switches. */
  draft?: AssistantDraft;
}) {
  const own = useRef<AssistantDraft>(newAssistantDraft());
  const draft = draftProp ?? own.current;
  const toast = useToast();
  const [history, setHistory] = useState<AssistantHistoryItem[] | null>(null);
  const [asked, setAsked] = useState<{ text: string; images: string[] } | null>(null);
  const [text, setText] = useState(draft.text);
  const [photos, setPhotosState] = useState<Pending[]>(draft.photos);
  /** The draft ref is the truth (an upload that ends after the panel was closed still lands in it). */
  const setPhotos = (fn: Pending[] | ((x: Pending[]) => Pending[])) => { draft.photos = typeof fn === "function" ? fn(draft.photos) : fn; setPhotosState(draft.photos); };
  useEffect(() => { draft.text = text; }, [text]); // eslint-disable-line react-hooks/exhaustive-deps
  const [busy, setBusy] = useState(false);
  const [remember, setRemember] = useState<Record<string, boolean>>({});
  const [defaults, setDefaults] = useState<Record<string, boolean>>({});
  const [acting, setActing] = useState<string | null>(null);
  /** The proposal applied in this visit: its card offers «Отменить». */
  const [last, setLast] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const dict = useDictation(text, setText, area, ASSISTANT_MAX_TEXT);
  const end = useRef<HTMLDivElement>(null);
  const base = `/api/estimates/${estimateId}`;

  const fail = async (e: unknown) => {
    if (isMissingAction(e)) { toast.show({ text: t("estimates.asst.unavailable"), tone: "bad" }); return; }
    if (e instanceof ApiError && e.status === 409) { await onStale(); toast.show({ text: e.message, tone: "bad", ms: 9000 }); return; }
    toast.error(e);
  };
  const post = <T,>(body: Record<string, unknown>) => api<T>(base, { method: "POST", body });

  useEffect(() => {
    let live = true;
    post<AssistantHistoryResponse>({ action: "assistant_history" }).then((r) => { if (live) setHistory(r.history ?? []); }, (e) => { if (live) { setHistory([]); if (!isMissingAction(e)) toast.error(e); } });
    return () => { live = false; };
  }, [estimateId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [history, busy]);

  const uploading = photos.some((p) => !p.id);
  const send = async (over?: { text: string; ids: string[] }) => {
    const q = (over?.text ?? text).trim();
    if (!q || busy || (!over && uploading)) return;
    const ids = over?.ids ?? photos.map((p) => p.id!).slice(0, ASSISTANT_MAX_IMAGES);
    setBusy(true); setAsked({ text: q, images: ids });
    if (!over) setText("");
    const kept = over ? [] : photos; if (!over) setPhotos([]);
    try {
      await flush();
      const r = await post<AssistantProposeResponse>({ action: "assistant", text: q, ...(ids.length ? { images: ids } : {}), rev: getRev() });
      setHistory(r.history);
      for (const p of kept) URL.revokeObjectURL(p.preview);
    } catch (e) {
      // the request stays in the field: nothing typed or attached is lost
      if (!over) { draft.text = q; setText(q); setPhotos(kept); }
      await fail(e);
    } finally { setAsked(null); setBusy(false); requestAnimationFrame(() => area.current?.focus()); }
  };

  const apply = async (p: AssistantProposal) => {
    setActing(p.id);
    try {
      await flush();
      const r = await post<AssistantApplyResponse<{ doc: EstimateDoc; rev: number }>>({ action: "assistant_apply", proposalId: p.id, rev: getRev(), ...(p.rule ? { remember: remember[p.id] ?? false } : {}), ...(p.number && canRules && defaults[p.id] ? { defaults: true } : {}) });
      onApplied(r.estimate, p);
      setHistory(r.history);
      setLast(p.id);
      if (r.lessonId) toast.ok(t("estimates.asst.remembered"));
    } catch (e) { await fail(e); } finally { setActing(null); }
  };
  /** A method: «Применить для всех новых смет» (all) / «Только эта смета» (this). This estimate is recalculated, hand edits kept. */
  const method = async (p: AssistantProposal, scope: "all" | "this") => {
    setActing(p.id);
    try {
      await flush();
      const r = await post<{ estimate: { doc: EstimateDoc; rev: number }; version: number | null; history: AssistantHistoryItem[] }>({ action: "assistant_method", proposalId: p.id, rev: getRev(), scope });
      onApplied(r.estimate, p);
      setHistory(r.history);
      setLast(p.id);
      toast.ok(scope === "all" ? t("formulas.asst.appliedAll", { v: r.version ?? "" }) : t("formulas.asst.appliedThis"));
    } catch (e) { await fail(e); } finally { setActing(null); }
  };
  const dismiss = async (p: AssistantProposal) => {
    setActing(p.id);
    try { setHistory((await post<AssistantHistoryResponse>({ action: "assistant_dismiss", proposalId: p.id })).history); } catch (e) { await fail(e); } finally { setActing(null); }
  };

  const addFiles = async (files: FileList | File[] | null): Promise<string[]> => {
    const got: string[] = [];
    if (!files?.length) return got;
    const room = ASSISTANT_MAX_IMAGES - photos.length;
    const list = [...files].filter((f) => f.type.startsWith("image/") || /\.hei[cf]$/i.test(f.name)).slice(0, Math.max(0, room));
    if (files.length > room) toast.show({ text: t("estimates.asst.maxPhotos", { n: ASSISTANT_MAX_IMAGES }), tone: "neutral" });
    if (file.current) file.current.value = "";
    const fresh = list.map((f) => ({ f, p: { key: Math.random().toString(36).slice(2), preview: URL.createObjectURL(f), id: null } as Pending }));
    setPhotos((x) => [...x, ...fresh.map((y) => y.p)]);
    await Promise.all(fresh.map(async ({ f, p }) => {
      try {
        const fd = new FormData(); fd.set("file", f);
        const r = await api<{ image: AssistantImage }>(`${base}/images`, { method: "POST", body: fd });
        setPhotos((x) => x.map((y) => (y.key === p.key ? { ...y, id: r.image.id } : y)));
        got.push(r.image.id);
      } catch (e) {
        setPhotos((x) => x.filter((y) => y.key !== p.key)); URL.revokeObjectURL(p.preview);
        await fail(e);
      }
    }));
    return got;
  };
  // photos dropped on the estimate: attach; the empty estimate's zone also asks right away
  useEffect(() => {
    if (!incoming) return;
    onIncomingTaken?.();
    void (async () => {
      const ids = await addFiles(incoming.files);
      if (incoming.send && ids.length) { setPhotos([]); await send({ text: t("estimates.photo.defaultText"), ids }); }
      else area.current?.focus();
    })();
  }, [incoming]); // eslint-disable-line react-hooks/exhaustive-deps

  const footer = (
    <div className="p-2.5" data-native-keys="">
      {photos.length > 0 && (
        <div className="mb-2 flex gap-2">
          {photos.map((ph, i) => (
            <span key={ph.key} className="relative">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={ph.preview} alt={t("estimates.asst.photoN", { n: i + 1 })} className={clsx("h-14 w-14 rounded-lg border border-line object-cover", !ph.id && "opacity-50")} />
              {!ph.id && <span className="absolute inset-0 flex items-center justify-center text-micro text-ink" aria-label={t("estimates.asst.uploading")}>…</span>}
              <button type="button" aria-label={t("estimates.asst.removePhoto")} onClick={() => { URL.revokeObjectURL(ph.preview); setPhotos((x) => x.filter((y) => y.key !== ph.key)); }}
                className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-ink text-micro text-white">×</button>
            </span>
          ))}
        </div>
      )}
      <div className="flex items-end gap-2">
        <input ref={file} type="file" accept="image/*,.heic,.heif" multiple className="sr-only" id={`est-photo-${estimateId}`} onChange={(e) => void addFiles(e.target.files)} />
        <label htmlFor={`est-photo-${estimateId}`} aria-label={t("estimates.asst.attach")} title={t("estimates.asst.attach")}
          className={clsx("flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-line bg-white hover:border-ink", photos.length >= ASSISTANT_MAX_IMAGES && "pointer-events-none opacity-40")}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden><path d="M4 7h4l2-3h4l2 3h4v12H4z" /><circle cx="12" cy="13" r="3.5" /></svg>
        </label>
        <div className="relative min-w-0 flex-1">
        <textarea ref={area} data-autofocus="" rows={1} value={text} maxLength={ASSISTANT_MAX_TEXT} placeholder={t("estimates.asst.placeholder")} aria-label={t("estimates.asst.placeholder")}
          onChange={(e) => { setText(e.target.value); e.currentTarget.style.height = "auto"; e.currentTarget.style.height = `${Math.min(140, e.currentTarget.scrollHeight)}px`; }}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }}
          className="max-h-36 min-h-[84px] w-full resize-none rounded-xl border border-line px-3 pb-12 pt-2.5 text-small outline-none focus:border-ink focus:ring-2 focus:ring-ink/15" />
        <MicButton browser corner showOff business="homestory" disabled={busy} onText={dict.onText} onInterim={dict.onInterim} />
        </div>
        <button type="button" disabled={busy || uploading || !text.trim()} onClick={() => void send()} aria-label={t("estimates.asst.send")} title={t("estimates.asst.send")}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-ink text-white disabled:opacity-30">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden><path d="M5 12h14M13 6l6 6-6 6" /></svg>
        </button>
      </div>
      {learned.rules.length > 0 && (
        <details className="mt-2 text-micro text-muted">
          <summary className="cursor-pointer">{t("estimates.learn.applied", { n: learned.rules.length })}</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">{learned.rules.map((r, i) => <li key={i}>{r}</li>)}</ul>
          {learned.hasText && <button type="button" className="mt-1 underline underline-offset-2 hover:text-ink" onClick={onReparse}>{t("estimates.learn.reparse")}</button>}
        </details>
      )}
    </div>
  );

  const mine = (key: string, tx: string, images: string[]) => (
    <div key={key} className="max-w-[85%] self-end whitespace-pre-wrap rounded-2xl rounded-br-md bg-stone px-3 py-2">
      {tx}
      {images.length > 0 && (
        <span className="mt-1.5 flex gap-1.5">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {images.map((id, i) => <img key={id} src={`${base}/images/${id}`} alt={t("estimates.asst.photoN", { n: i + 1 })} className="h-12 w-12 rounded-md border border-line object-cover" />)}
        </span>
      )}
    </div>
  );

  return (
    <Panel id="assistant" tall title={t("estimates.rail.assistant")} onClose={onClose} footer={footer}>
      <div className="flex flex-col gap-3 px-4 py-3 text-small leading-snug" aria-live="polite" data-native-keys="">
        {history === null && <p className="py-6 text-center text-muted">{t("estimates.asst.loading")}</p>}
        {history?.length === 0 && !asked && (
          <div className="rounded-xl bg-stone px-3 py-3">
            <p className="font-semibold">{empty ? t("estimates.asst.emptyTitle") : t("estimates.asst.startTitle")}</p>
            <p className="mt-1 text-muted">{t("estimates.asst.example")}</p>
          </div>
        )}
        {history?.map((h) => (
          <div key={h.id} className="flex flex-col gap-2">
            {mine("q", h.text, h.images)}
            <ProposalCard p={h.proposal} status={h.status} busy={acting === h.proposal.id} remember={remember[h.proposal.id] ?? false}
              onRemember={(v) => setRemember((x) => ({ ...x, [h.proposal.id]: v }))} onApply={() => void apply(h.proposal)} onDismiss={() => void dismiss(h.proposal)}
              canRules={canRules} defaults={defaults[h.proposal.id] ?? false} onDefaults={(v) => setDefaults((x) => ({ ...x, [h.proposal.id]: v }))} onMethod={(scope) => void method(h.proposal, scope)} onPick={(tx) => void send({ text: tx, ids: [] })}
              onUndo={h.status === "applied" && last === h.proposal.id ? () => { if (onUndoApply()) setLast(null); else toast.show({ text: t("estimates.asst.undoLate"), tone: "neutral" }); } : undefined} />
          </div>
        ))}
        {asked && mine("asked", asked.text, asked.images)}
        {busy && <div className="flex items-center gap-2 text-muted"><span className="h-2 w-2 animate-pulse rounded-full bg-ink/40" />{t("estimates.asst.thinking")}</div>}
        <div ref={end} />
      </div>
    </Panel>
  );
}

/** «Tills · пошив: 62,36 → 64,14 €»: the sum of a «metres × price = sum» value; anything else as it is. */
export const shortValue = (v: string | null) => (v === null ? null : /=\s*([^=]+€)\s*$/.exec(v)?.[1].trim() ?? v);

/** Changes of a proposal grouped by window / place, in their order: [where, changes]. */
export function groupChanges(changes: AssistantChange[]): [string, AssistantChange[]][] {
  const out = new Map<string, AssistantChange[]>();
  for (const c of changes) out.set(c.where, [...(out.get(c.where) ?? []), c]);
  return [...out];
}

/**
 * The answer of the assistant: what it will do, «Итого 2 164,25 → 2 240,46 € (+76,21 €)», «Проверьте: …» where it took the most likely
 * reading, the changes by window («Tills · пошив: 62,36 → 64,14 €», the «metres × price» behind «подробнее ▸»), what it does on the way
 * under «Заодно:», and [Применить] [Не надо] always in view (sticky). Status: «Ждёт подтверждения» / «Применено · Отменить» / «Отклонено».
 */
export function ProposalCard({ p, status = "proposed", busy, remember, onRemember, onApply, onDismiss, onUndo, canRules = false, defaults = false, onDefaults, onMethod, onPick }: {
  p: AssistantProposal; status?: AssistantProposalStatus; busy: boolean; remember: boolean; onRemember: (v: boolean) => void; onApply: () => void; onDismiss: () => void;
  /** «Отменить» of the last applied proposal (one undo step for the whole apply). */ onUndo?: () => void;
  /** Owner / estimator: may make a method / a number a rule for all new estimates. */ canRules?: boolean;
  defaults?: boolean; onDefaults?: (v: boolean) => void;
  /** A method proposal: «Применить для всех новых смет» / «Только эта смета». */ onMethod?: (scope: "all" | "this") => void;
  /** A variant button of a question with catalog choices: the answer goes as the next message. */ onPick?: (text: string) => void;
}) {
  const [more, setMore] = useState(false);
  const done = status !== "proposed";
  const isMethod = !!p.method;
  const canApply = !isMethod && (p.changes.length > 0 || !!p.rule || (!!p.number && canRules));
  /** An answer with nothing to apply (a question, an explanation) is not «ждёт подтверждения»: it only has «Понятно». */
  const actionable = isMethod || canApply;
  const sum = t("estimates.assistant.f.sum");
  const asked = p.changes.filter((c) => !c.extra), extra = p.changes.filter((c) => c.extra);
  const diff = p.totalAfter - p.totalBefore;
  const line = (c: AssistantChange, i: number) => {
    const before = more ? c.before : shortValue(c.before), after = more ? c.after : shortValue(c.after);
    return (
      <li key={i} className={clsx(c.field === sum && "text-ink-2")} data-change="">
        {c.field ? `${c.field}: ` : ""}{before !== null && before !== "" && <><s className="text-muted">{before}</s> → </>}{after !== null ? <b>{after}</b> : <span className="text-bad-text">{t("estimates.asst.removed")}</span>}
      </li>
    );
  };
  const groups = (list: AssistantChange[]) => groupChanges(list).map(([where, cs]) => (
    <div key={where} className="mt-1.5">
      <div className="text-micro font-semibold text-ink-2">{where}</div>
      <ul className="space-y-0.5 tabular-nums">{cs.map(line)}</ul>
    </div>
  ));
  const details = p.changes.some((c) => shortValue(c.before) !== c.before || shortValue(c.after) !== c.after);
  return (
    <div className={clsx("max-w-[97%] rounded-xl border", done ? "border-line bg-stone/40" : "border-ink/20 bg-white")} data-proposal="">
      <div className="px-3 pt-2.5">
        {p.totalBefore !== p.totalAfter && (
          <div className="text-body tabular-nums" data-total-line="">
            {t("estimates.asst.total")} {eur(p.totalBefore)} → <b>{eur(p.totalAfter)}</b> <span className={clsx("text-small", diff > 0 ? "text-ink-2" : "text-ok-text")}>({diff > 0 ? "+" : "−"}{eur(Math.abs(diff))})</span>
          </div>
        )}
        {p.summary && <p className="mt-0.5 whitespace-pre-wrap">{p.summary}</p>}
        {p.note && <p className="mt-1 text-micro text-muted">{p.note}</p>}
        {p.checks?.map((c, i) => <p key={i} className="mt-1.5 rounded-lg bg-warn/10 px-2 py-1 text-small text-warn-text" data-check="">{t("estimates.asst.check", { text: c })}</p>)}
        {asked.length > 0 && groups(asked)}
        {extra.length > 0 && (
          <div className="mt-2 border-t border-line pt-1.5" data-extra="">
            <div className="text-micro font-semibold text-muted">{t("estimates.asst.extra")}</div>
            {groups(extra)}
          </div>
        )}
        {details && <button type="button" className="mt-1.5 text-micro text-ink-2 underline underline-offset-2 hover:text-ink" aria-expanded={more} onClick={() => setMore((v) => !v)}>{more ? t("estimates.asst.less") : t("estimates.asst.more")}</button>}
        {p.kind && p.kind !== "edit" && <KindNote p={p} />}
        {p.method && <MethodBlock m={p.method} />}
        {p.number && !done && canRules && (
          <label className="mt-2.5 flex items-start gap-2 text-small text-ink-2" data-number="">
            <input type="checkbox" className="mt-0.5" checked={defaults} onChange={(e) => onDefaults?.(e.target.checked)} />
            <span>{t("formulas.asst.number", { key: p.number.key, a: p.number.current ?? "—", b: p.number.value })}</span>
          </label>
        )}
        {p.questions.length > 0 && (
          <ul className="mt-2 list-disc space-y-0.5 pl-4 text-ink-2">{p.questions.map((q, i) => <li key={i}>{q}</li>)}</ul>
        )}
        {p.choices?.map((c, i) => (
          <div key={i} className="mt-2" data-choices="">
            <p className="text-ink-2">{c.question}</p>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {c.options.map((o) => (
                <button key={o} type="button" disabled={done || busy || !onPick} onClick={() => onPick?.(`${c.question.replace(/\?\s*$/, "")}: ${o}`)}
                  className="rounded-lg border border-line bg-white px-2.5 py-1 text-small text-ink hover:bg-stone disabled:opacity-50">{o}</button>
              ))}
            </div>
          </div>
        ))}
        {p.rule && !done && (
          <label className="mt-2.5 flex items-start gap-2 text-small text-ink-2">
            <input type="checkbox" className="mt-0.5" checked={remember} onChange={(e) => onRemember(e.target.checked)} />
            <span>{t("estimates.asst.rememberRule", { rule: p.rule.text })}</span>
          </label>
        )}
      </div>
      <div className={clsx("mt-2 flex flex-wrap items-center gap-2 rounded-b-xl border-t border-line px-3 py-2", !done && "sticky bottom-0 bg-white")} data-actions="">
        <span className="mr-auto text-micro text-muted" data-status={status}>
          {status === "applied" ? <>{t("estimates.asst.applied")}{onUndo && <> · <button type="button" className="text-ink-2 underline underline-offset-2 hover:text-ink" onClick={onUndo}>{t("estimates.kb.undoShort")}</button></>}</>
            : status === "dismissed" ? (actionable ? t("estimates.asst.dismissed") : null) : actionable ? t("estimates.asst.waiting") : null}
        </span>
        {!done && isMethod && (
          <>
            <button type="button" disabled={busy} onClick={onDismiss} className="min-h-10 rounded-xl border border-line px-3.5 text-small hover:border-ink disabled:opacity-50">{t("formulas.asst.cancel")}</button>
            <button type="button" disabled={busy} onClick={() => onMethod?.("this")} className="min-h-10 rounded-xl border border-ink px-3.5 text-small font-semibold hover:bg-stone disabled:opacity-50" data-method="this">{t("formulas.asst.this")}</button>
            {canRules && <button type="button" disabled={busy} onClick={() => onMethod?.("all")} className="min-h-10 rounded-xl bg-ink px-4 text-small font-semibold text-white hover:bg-ink-2 disabled:opacity-50" data-method="all">{busy ? t("estimates.asst.applying") : t("formulas.asst.all")}</button>}
          </>
        )}
        {!done && !actionable && (
          <button type="button" disabled={busy} onClick={onDismiss} data-gotit="" className="min-h-10 rounded-xl border border-line px-3.5 text-small hover:border-ink disabled:opacity-50">{t("estimates.asst.gotIt")}</button>
        )}
        {!done && canApply && (
          <>
            <button type="button" disabled={busy} onClick={onDismiss} className="min-h-10 rounded-xl border border-line px-3.5 text-small hover:border-ink disabled:opacity-50">{t("estimates.asst.dismiss")}</button>
            <button type="button" disabled={busy} onClick={onApply} className="min-h-10 rounded-xl bg-ink px-4 text-small font-semibold text-white hover:bg-ink-2 disabled:opacity-50">{busy ? t("estimates.asst.applying") : t("estimates.asst.apply")}</button>
          </>
        )}
      </div>
    </div>
  );
}

/** What kind of correction this is (lesson / number / method / «Ждёт доработки»): one line, so the person knows where it goes. */
function KindNote({ p }: { p: AssistantProposal }) {
  if (p.kind === "cannot") {
    return <p className="mt-2 rounded-lg bg-warn/10 px-2 py-1.5 text-small text-warn-text" data-queued="">{t("formulas.asst.queued")}{p.queued?.text ? <><br /><span className="text-micro">{p.queued.text}</span></> : null}</p>;
  }
  const label = p.kind === "lesson" ? t("formulas.asst.kindLesson") : p.kind === "number" ? t("formulas.asst.kindNumber") : p.kind === "method" ? t("formulas.asst.kindMethod") : "";
  return label ? <p className="mt-1.5 text-micro font-semibold text-muted" data-kind={p.kind}>{label}</p> : null;
}

/**
 * A changed calculation method: the formula before → after in words, why, the result on this estimate (было → стало, the lines) and on the
 * last 20 + golden estimates; a golden estimate that would change is amber «эталон изменится». Nothing is applied by itself.
 */
export function MethodBlock({ m }: { m: NonNullable<AssistantProposal["method"]> }) {
  const [all, setAll] = useState(false);
  const rows = all ? m.impact.changed : m.impact.changed.slice(0, 6);
  return (
    <div className="mt-2 space-y-2" data-method-block="">
      <div className="rounded-lg bg-stone px-2.5 py-2">
        <div className="text-micro font-semibold text-ink-2">{t(`formulas.slot.${m.key}`)}</div>
        <div className="mt-1 text-small"><span className="text-muted">{t("formulas.asst.before")}</span> <s className="text-muted">{m.formulaBefore}</s></div>
        <div className="text-small"><span className="text-muted">{t("formulas.asst.after")}</span> <b>{m.formulaAfter}</b></div>
        {(m.was || m.now) && <p className="mt-1 text-small">{m.was} → <b>{m.now}</b></p>}
        {m.why && <p className="mt-0.5 text-micro text-muted">{t("formulas.asst.why", { why: m.why })}</p>}
      </div>
      {m.here && (
        <div data-here="">
          <div className="text-small tabular-nums">{t("formulas.asst.here")} {eur(m.here.before)} → <b>{eur(m.here.after)}</b></div>
          {m.here.changes.length > 0 && groupChanges(m.here.changes).map(([where, cs]) => (
            <div key={where} className="mt-1">
              <div className="text-micro font-semibold text-ink-2">{where}</div>
              <ul className="space-y-0.5 tabular-nums">{cs.map((c, i) => <li key={i}>{c.field ? `${c.field}: ` : ""}{c.before !== null && <><s className="text-muted">{shortValue(c.before)}</s> → </>}<b>{shortValue(c.after) ?? t("estimates.asst.removed")}</b></li>)}</ul>
            </div>
          ))}
        </div>
      )}
      <ImpactList impact={m.impact} rows={rows} />
      {m.impact.changed.length > 6 && <button type="button" className="text-micro text-ink-2 underline underline-offset-2" onClick={() => setAll((v) => !v)}>{all ? t("estimates.asst.less") : t("formulas.impact.all", { n: m.impact.changed.length })}</button>}
    </div>
  );
}

/** «Проверено 24 сметы (эталонов 18): изменятся 5» and the rows; golden ones amber «эталон изменится». */
export function ImpactList({ impact, rows }: { impact: NonNullable<AssistantProposal["method"]>["impact"]; rows?: NonNullable<AssistantProposal["method"]>["impact"]["changed"] }) {
  const list = rows ?? impact.changed;
  return (
    <div data-impact="">
      <p className="text-small text-ink-2">
        {t("formulas.impact.summary", { n: impact.checked, g: impact.golden, c: impact.changed.length })}
        {impact.goldenChanged > 0 && <span className="ml-1 rounded bg-warn/15 px-1.5 py-0.5 text-micro font-semibold text-warn-text">{t("formulas.impact.goldenN", { n: impact.goldenChanged })}</span>}
      </p>
      {list.length > 0 && (
        <ul className="mt-1 space-y-0.5 text-small tabular-nums">
          {list.map((r) => (
            <li key={r.id} className={clsx("flex flex-wrap items-baseline gap-x-2 rounded px-1", r.golden && "bg-warn/10")} data-golden={r.golden ? "1" : undefined}>
              <a href={`/orders/estimates/${r.id}`} className="font-semibold underline-offset-2 hover:underline">№{r.number}</a>
              <span className="min-w-0 truncate text-muted">{r.title}</span>
              <span className="ml-auto">{eur(r.before)} → <b>{eur(r.after)}</b> ({r.after > r.before ? "+" : "−"}{eur(Math.abs(r.after - r.before))})</span>
              {r.golden && <span className="text-micro font-semibold text-warn-text">{t("formulas.impact.golden")}</span>}
            </li>
          ))}
        </ul>
      )}
      {impact.failed > 0 && <p className="text-micro text-muted">{t("formulas.impact.failed", { n: impact.failed })}</p>}
    </div>
  );
}
