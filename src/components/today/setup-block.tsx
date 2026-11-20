"use client";
import { useEffect, useState } from "react";
import { SetupItem } from "@/components/ui/setup-item";
import type { SetupRow } from "@/lib/today/setup";

const KEY = "today.setup.hiddenUntil";
const dayKey = (d: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Riga" }).format(d);

/** «Настройка · K из 8» (03-spec §4.6): сворачивается, прячется «до завтра», исчезает при 8 из 8 (тогда блок не рисуется вовсе). */
export function SetupBlock({ rows, done }: { rows: SetupRow[]; done: number }) {
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState(false);
  useEffect(() => { try { const until = localStorage.getItem(KEY); if (until && until > dayKey(new Date())) setHidden(true); } catch { /* storage unavailable */ } }, []);
  if (hidden || done >= rows.length) return null;
  const todo = rows.filter((r) => r.status !== "done");
  const shown = open ? todo : todo.slice(0, 2);
  return (
    <section aria-label="Настройка" className="card px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="h2 min-w-0">Настройка · {done} из {rows.length}</h2>
        <button type="button" className="btn-quiet ml-auto min-h-11" onClick={() => {
          try { localStorage.setItem(KEY, dayKey(new Date(Date.now() + 86_400_000))); } catch { /* ignore */ }
          setHidden(true);
        }}>Скрыть до завтра</button>
      </div>
      <ul className="divide-y divide-line">
        {shown.map((r) => <SetupItem key={r.key} title={r.title} gives={r.gives} status={r.status} note={r.note} action={r.action} />)}
      </ul>
      {todo.length > 2 && (
        <button type="button" className="link min-h-11" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Свернуть" : `…ещё ${todo.length - 2}`}</button>
      )}
    </section>
  );
}
