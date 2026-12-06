"use client";
/**
 * SA MG5 «Монтажи» on the idea board (components/montage-board.tsx, copied 07.12, panel components): the Reels the service found for each
 * exported auto-montage — one tap «Да» / «Нет» —, the linked montages with their numbers, how many are measured for the scores, and
 * what worked best. Only our database changes on a tap. Words: SA board-copy.ts.
 */
import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api-client";
import { EmptyState } from "@/components/ui/empty-state";
import { leaderLine, montageBoardText as tx, montageGenreLabel } from "@/lib/montage/board-copy";
import type { MontageBoardDto } from "@/lib/video-editor/montage-run";

const L = "ru" as const;
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("ru-RU", { day: "numeric", month: "short" }) : "—");

export function MontageBoard({ business }: { business: "polar" | "homestory" }) {
  const [board, setBoard] = useState<MontageBoardDto | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const load = useCallback(() => { setError(false); api<{ board: MontageBoardDto }>(`/api/video/montage-board?business=${business}`).then((r) => setBoard(r.board), () => setError(true)); }, [business]);
  useEffect(() => { load(); }, [load]);
  async function decide(planId: string, remoteId: string, decision: "yes" | "no") {
    setBusy(planId); setNote("");
    try {
      const r = await api<{ result: string }>("/api/video/montage-board", { method: "POST", body: { planId, remoteId, decision } });
      setNote(r.result === "linked" ? tx(L, "linkedYes") : r.result === "declined" ? tx(L, "linkedNo") : tx(L, "stale"));
      load();
    } catch { setNote(tx(L, "failed")); } finally { setBusy(null); }
  }
  return (
    <section className="card space-y-3 p-4" aria-labelledby={`montage-board-${business}`} data-testid="montage-board">
      <h2 id={`montage-board-${business}`} className="h2">{tx(L, "tab")}</h2>
      <p className="text-small text-muted">{tx(L, "intro")}</p>
      {error && <EmptyState bare kind="error" text={tx(L, "error")} />}
      {!board && !error && <EmptyState bare kind="loading" rows={2} />}
      {note && <p role="status" className="text-small">{note}</p>}
      {board && (
        <>
          {board.candidates.length === 0 && board.linked.length === 0 && board.waiting === 0 && <p className="text-small text-muted">{tx(L, "empty")}</p>}
          {board.candidates.map((c) => (
            <div key={c.planId} className="flex flex-wrap items-center gap-3 rounded-lg border border-primary/40 bg-primary/5 p-3" data-testid="montage-board-ask">
              {c.candidate.thumbnailUrl ? <img src={c.candidate.thumbnailUrl} alt={tx(L, "thumbAlt")} className="h-20 w-12 rounded object-cover" referrerPolicy="no-referrer" /> : <span className="text-micro text-muted">{tx(L, "noThumb")}</span>}
              <div className="min-w-0 flex-1">
                <p className="font-semibold">{tx(L, "ask")}</p>
                <p className="text-micro text-muted">{tx(L, "askMeta", { genre: montageGenreLabel(L, c.genre), when: when(c.candidate.publishedAt) })}</p>
                {c.candidate.permalink && <a className="text-micro underline" href={c.candidate.permalink} target="_blank" rel="noreferrer">{tx(L, "openPost")}</a>}
              </div>
              <div className="flex gap-2">
                <button type="button" className="btn-primary min-h-[40px]" disabled={busy === c.planId} onClick={() => void decide(c.planId, c.candidate.remoteId, "yes")}>{busy === c.planId ? tx(L, "saving") : tx(L, "yes")}</button>
                <button type="button" className="btn-ghost min-h-[40px]" disabled={busy === c.planId} onClick={() => void decide(c.planId, c.candidate.remoteId, "no")}>{tx(L, "no")}</button>
              </div>
            </div>
          ))}
          {board.waiting > 0 && <p className="text-small text-muted">{tx(L, "waiting", { n: board.waiting })}</p>}
          <div>
            <h3 className="mb-1 text-small font-semibold">{tx(L, "linkedTitle")}</h3>
            {board.linked.length === 0 ? <p className="text-small text-muted">{tx(L, "linkedNone")}</p> : (
              <ul className="divide-y divide-line text-small">
                {board.linked.map((r) => (
                  <li key={r.planId} className="flex flex-wrap items-center gap-x-3 py-1.5">
                    <strong>{montageGenreLabel(L, r.genre)}</strong>
                    <span className="text-micro text-muted">{when(r.publishedAt)} · {r.window === null ? tx(L, "notMeasured") : tx(L, r.window)}</span>
                    <span className="text-micro">{r.likes === null && r.comments === null ? tx(L, "noData") : tx(L, "metrics", { likes: r.likes ?? "—", comments: r.comments ?? "—" })}</span>
                    {r.lift !== null && <span className="text-micro font-semibold">×{r.lift.toFixed(1)}</span>}
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-1 text-micro text-muted">{tx(L, "viewsLocked")}</p>
          </div>
          <div>
            <h3 className="mb-1 text-small font-semibold">{tx(L, "dataTitle")}</h3>
            <p className="text-small">{board.data.unlocked ? tx(L, "dataOk", { n: board.data.measured }) : tx(L, "dataFew", { n: board.data.measured })}</p>
          </div>
          <div>
            <h3 className="mb-1 text-small font-semibold">{tx(L, "leaderTitle")}</h3>
            {board.leaders.length === 0 ? <p className="text-small text-muted">{tx(L, "leaderNone")}</p> : (
              <ul className="space-y-1 text-small">{board.leaders.map((l) => <li key={l.id}>{leaderLine(L, l.reasons)} · ×{l.lift.toFixed(1)}</li>)}</ul>
            )}
            {board.leaders.length > 0 && <p className="mt-1 text-micro text-muted">{tx(L, "leaderMemory")}</p>}
          </div>
        </>
      )}
    </section>
  );
}
