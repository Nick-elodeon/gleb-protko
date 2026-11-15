"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { LearningCard } from "@/lib/lab/board";
import { VerdictChip } from "./metric-verdict";
import { VERDICT_LABEL } from "@/lib/lab/types";

const BIZ: Record<string, string> = { polar: "Polar", homestory: "HomeStory" };

/** «Знания»: what we found out, one sentence each, with the verdict and a link back to the experiment. */
export function Learnings({ items, q }: { items: LearningCard[]; q: string }) {
  const router = useRouter();
  const [text, setText] = useState(q);
  return (
    <div className="space-y-3">
      <form onSubmit={(e) => { e.preventDefault(); router.push(text.trim() ? `/lab?view=knowledge&q=${encodeURIComponent(text.trim())}` : "/lab?view=knowledge"); }} role="search" className="max-w-md">
        <input className="input" type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Поиск по знаниям" aria-label="Поиск по знаниям" />
      </form>
      {items.length === 0 ? (
        <p className="rounded-xl border border-dashed border-line p-6 text-center text-sm text-muted">
          {q ? "По этому запросу знаний нет." : "Знаний пока нет. Закройте эксперимент, и одно предложение о том, что вы узнали, появится здесь — его сохраняет человек."}
        </p>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2" data-lab-learnings>
          {items.map((l) => (
            <li key={l.id} className="card p-3.5">
              <p className="text-[15px] font-semibold leading-snug text-ink">{l.statement}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px] text-muted">
                {l.verdict && <VerdictChip verdict={l.verdict} word={VERDICT_LABEL[l.verdict]} />}
                {l.business && <span className="chip bg-stone-2">{BIZ[l.business]}</span>}
                {l.experimentId && <Link href={`/lab/${l.experimentId}`} className="text-info underline">{l.experimentCode} {l.experimentTitle}</Link>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
