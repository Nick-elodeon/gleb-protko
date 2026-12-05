"use client";
import { useEffect, useState } from "react";
import { api } from "@/lib/api-client";
import { EmptyState } from "@/components/ui/empty-state";
import type { IdeaBoard as Board } from "@/lib/content/d/idea-outcomes";
import { enumLabel, plural } from "@/lib/content/ie/labels";

/**
 * «Табло идей» (IE3): what really worked. Leaders of the business (×lift against the brand's usual post, the hypotheses from the idea's
 * card marked as assumptions, «по неполным метрикам» while only likes and comments are readable), whether each format has enough posts
 * to compare, the last measurements and how many published posts still wait for their window. Read-only.
 */
const REASON: Record<string, string> = { format: "формат", hook_type: "первая фраза", topic_class: "тема", motive: "мотив", proof: "доказательство" };
const reasonText = (r: { kind: string; value: string }) => {
  const value = r.kind === "hook_type" ? enumLabel("hook", r.value) : r.kind === "format" ? enumLabel("format", r.value) : r.kind === "motive" ? enumLabel("motive", r.value) : r.kind === "proof" ? enumLabel("proof", r.value) : r.value.replace(/_/g, " ");
  return `${REASON[r.kind] ?? r.kind}: ${value}`;
};
const liftText = (lift: number | null) => (lift === null ? "—" : lift >= 1.15 ? `выше нормы ×${lift.toFixed(1)}` : lift <= 0.85 ? `ниже нормы ×${lift.toFixed(1)}` : "в норме");
const BIZ_NAME: Record<string, string> = { polar: "Polar", homestory: "HomeStory" };

export function IdeaBoard({ business }: { business: "polar" | "homestory" }) {
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let live = true;
    setBoard(null); setError(false);
    api<{ board: Board }>(`/api/content/idea-board?business=${business}`).then((r) => { if (live) setBoard(r.board); }).catch(() => { if (live) setError(true); });
    return () => { live = false; };
  }, [business]);

  return (
    <section className="card space-y-3 p-4" aria-labelledby={`board-${business}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id={`board-${business}`} className="h2">Табло идей · {BIZ_NAME[business]}</h2>
        {board && board.pending.posts > 0 && (
          <p className="text-small text-muted">Ждут замера: {board.pending.posts} {plural(board.pending.posts, "пост", "поста", "постов")}{board.pending.nextInHours !== null ? ` · ближайший через ${board.pending.nextInHours < 24 ? `${board.pending.nextInHours} ч` : `${Math.ceil(board.pending.nextInHours / 24)} дн.`}` : ""}</p>
        )}
      </div>
      {error && <EmptyState bare kind="error" text="Табло не загрузилось. Обновите страницу." />}
      {!board && !error && <EmptyState bare kind="loading" rows={3} />}
      {board && (
        <>
          {board.leaders.length ? (
            <ul className="grid gap-2 md:grid-cols-2">
              {board.leaders.map((l) => (
                <li key={l.id} className="rounded-lg border border-line p-3 text-small">
                  <p className="flex flex-wrap items-center gap-1.5 text-micro text-muted">
                    <span>{enumLabel("network", l.network)} · {enumLabel("format", l.format)}</span>
                    <span className="font-semibold text-ink">×{l.lift.toFixed(1)} к норме</span>
                    {l.status === "used" && <span>· уже в плане</span>}
                    {l.incomplete && <span>· по неполным метрикам</span>}
                  </p>
                  <p className="mt-1 font-semibold">{l.title || "Пост без названия"}</p>
                  {l.reasons.length > 0 && <p className="mt-1 text-micro text-muted">Предположения, почему сработало: {l.reasons.map(reasonText).join(" · ")}</p>}
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState bare kind="little_history" title="Лидеров пока нет" text="Через неделю после публикаций здесь появится, что сработало лучше обычного." />
          )}
          {board.groups.length > 0 && (
            <div>
              <h3 className="mb-1 text-small font-semibold">Хватает ли данных</h3>
              <ul className="flex flex-wrap gap-1.5">
                {board.groups.map((g) => (
                  <li key={`${g.network}-${g.format}`} className="rounded-full border border-line px-2.5 py-0.5 text-micro">
                    {enumLabel("network", g.network)} · {enumLabel("format", g.format)}: {g.ok ? `${g.n} постов — можно сравнивать` : `мало данных: ${g.n} из 8`}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {board.recent.length > 0 && (
            <details>
              <summary className="cursor-pointer text-small font-semibold">Последние замеры</summary>
              <ul className="mt-2 divide-y divide-line text-small">
                {board.recent.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 py-1.5">
                    <span className="min-w-0 flex-1 truncate">{r.title ?? "Пост не из плана"}</span>
                    <span className="text-micro text-muted">{enumLabel("format", r.format)} · {r.windowKind === "early" ? "ранний срез" : "итог"}{r.late ? " · с опозданием" : ""}</span>
                    <span className="num text-micro">♥ {r.likes ?? "—"} · 💬 {r.comments ?? "—"}</span>
                    <span className="text-micro font-semibold">{liftText(r.lift)}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </section>
  );
}
