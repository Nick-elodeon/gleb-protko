"use client";
import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api-client";
import { fmtDateTime } from "@/components/ui/datetime";
import type { Ed } from "./ed";

type Row = { version: number; source: string; note: string | null; createdAt: string; summary: { words: number; cuts: number; overlays: number; seconds: number } | null };
const SRC: Record<string, string> = { edit: "правка", transcript: "расшифровка", cleanup: "очистка", ai_plan: "ИИ-вставки", template: "шаблон", revert: "возврат", import: "начало" };

export function VersionsPanel({ ed, onReverted }: { ed: Ed; onReverted: (newVersion: number) => Promise<void> }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState<number | null>(null);
  const load = useCallback(async () => {
    try { setRows((await api<{ versions: Row[] }>(`/api/video/projects/${ed.projectId}/versions`)).versions); setErr(""); } catch (e) { setErr(errorMessage(e)); }
  }, [ed.projectId]);
  useEffect(() => { void load(); }, [load, ed.savedVersion]);
  return (
    <section className="card p-3" data-testid="versions-panel">
      <h3 className="h2">Версии проекта</h3>
      <p className="text-xs text-muted">Каждое сохранение — новая версия; возврат создаёт ещё одну, ничего не стирается. Экспорт запоминает, из какой версии он сделан.</p>
      {ed.dirty && <p className="mt-1 text-xs text-warn-text">Есть несохранённые правки: сохраните их, прежде чем возвращаться к старой версии.</p>}
      {err && <p role="alert" className="mt-2 text-sm text-bad-text">{err}</p>}
      {!rows ? <p className="mt-2 text-sm text-muted">Загружаю…</p> : (
        <ul className="mt-2 divide-y divide-line">
          {rows.map((r) => (
            <li key={r.version} className="flex flex-wrap items-center gap-2 py-2 text-sm" data-testid="version-row">
              <span className="font-semibold">v{r.version}</span>
              {r.version === ed.savedVersion && <span className="chip bg-ok/10 text-ok-text">текущая</span>}
              {ed.project.exportedVersion === r.version && <span className="chip bg-primary/10 text-primary">экспорт</span>}
              <span className="chip bg-stone-2 text-muted">{SRC[r.source] ?? r.source}</span>
              <span className="min-w-0 flex-1 truncate text-xs text-muted">{r.note ?? ""}{r.summary ? ` · слов ${r.summary.words}, вырезов ${r.summary.cuts}, плашек ${r.summary.overlays}, ${r.summary.seconds} с` : ""} · {fmtDateTime(r.createdAt)}</span>
              {ed.canWrite && r.version !== ed.savedVersion && (
                <button type="button" className="btn-ghost min-h-[40px]" disabled={ed.dirty || busy !== null} data-testid="revert"
                  onClick={async () => {
                    setBusy(r.version);
                    try { const x = await api<{ version: number }>(`/api/video/projects/${ed.projectId}/versions/${r.version}`, { method: "POST", body: { baseVersion: ed.savedVersion } }); await onReverted(x.version); ed.say(`Вернулись к версии ${r.version}: это новая версия ${x.version}.`, "ok"); }
                    catch (e) { setErr(errorMessage(e)); } finally { setBusy(null); }
                  }}>Вернуться</button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
