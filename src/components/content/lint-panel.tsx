"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api, errorMessage } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";

export type LintItem = { code: string; level: "block" | "warn" | "info"; term: string; message: string; hint: string; acked: boolean };
const MUSIC = [{ v: "", l: "Не указано" }, { v: "own", l: "Своя" }, { v: "licensed", l: "Лицензия" }, { v: "none", l: "Без музыки" }, { v: "library", l: "Из библиотеки Instagram" }];
const TONE = { block: "border-bad/40 bg-bad/[0.06]", warn: "border-warn/40 bg-warn/[0.07]", info: "border-line bg-stone-2/50" } as const;
const LABEL = { block: "Нельзя публиковать", warn: "Проверьте", info: "К сведению" } as const;

/** Findings of the marketing linter for a post: what is wrong, how to fix, the owner's confirmation of a warning, and the music field. */
export function LintPanel({ postId, items, music, isVideo, canAck, locked }: { postId: string; items: LintItem[]; music: string | null; isVideo: boolean; canAck: boolean; locked: boolean }) {
  const router = useRouter(); const toast = useToast(); const [busy, setBusy] = useState(false); const [open, setOpen] = useState<string | null>(null);
  async function call(fn: () => Promise<unknown>, ok: string) { if (busy) return; setBusy(true); try { await fn(); toast.ok(ok); setOpen(null); router.refresh(); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); } }
  if (items.length === 0 && !isVideo) return null;
  return (
    <section aria-label="Проверка текста" className="card space-y-3 p-4">
      <h2 className="h2">Проверка текста</h2>
      {items.length === 0 && <p role="status" className="text-sm text-ok-text">Замечаний нет.</p>}
      <ul className="space-y-2">
        {items.map((f) => {
          const key = `${f.code}:${f.term}`;
          return (
            <li key={key} className={`rounded-lg border p-3 text-sm ${TONE[f.level]}`}>
              <p><span className="font-semibold">{LABEL[f.level]}:</span> {f.message}{f.acked && <span className="ml-1 font-semibold text-ok-text">Подтверждено владельцем.</span>}</p>
              <p className="mt-0.5 text-muted">{f.hint}</p>
              {f.level === "warn" && !f.acked && canAck && !locked && (open !== key ? <button type="button" className="btn-ghost mt-2" onClick={() => setOpen(key)}>Подтвердить с источником</button> : (
                <form className="mt-2 grid gap-2" onSubmit={(e) => { e.preventDefault(); const d = new FormData(e.currentTarget); call(() => api(`/api/posts/${postId}`, { method: "POST", body: { action: "lint_ack", ruleCode: f.code, term: f.term, reason: d.get("reason"), evidenceUrl: d.get("url") } }), "Подтверждено"); }}>
                  <label className="text-xs text-muted">Почему можно<input name="reason" required minLength={10} maxLength={500} className="input mt-0.5" /></label>
                  <label className="text-xs text-muted">Ссылка на источник<input name="url" type="url" required placeholder="https://" className="input mt-0.5" /></label>
                  <div className="flex gap-2"><button type="submit" className="btn-primary" disabled={busy}>Подтвердить</button><button type="button" className="btn-ghost" onClick={() => setOpen(null)}>Отмена</button></div>
                </form>))}
            </li>
          );
        })}
      </ul>
      {isVideo && (
        <label className="block text-sm font-semibold">Музыка в ролике
          <select className="input mt-1 w-full max-w-xs" value={music ?? ""} disabled={busy || locked} onChange={(e) => call(() => api(`/api/posts/${postId}`, { method: "PATCH", body: { music: e.target.value || null } }), "Сохранено")}>{MUSIC.map((m) => <option key={m.v} value={m.v}>{m.l}</option>)}</select>
          <span className="mt-1 block text-xs font-normal text-muted">Музыку из библиотеки Instagram нельзя брать в рекламу.</span>
        </label>
      )}
    </section>
  );
}
