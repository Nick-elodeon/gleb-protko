"use client";
import { useEffect, useState } from "react";
import clsx from "clsx";
import { api, errorMessage } from "@/lib/api-client";
import { t } from "@/i18n";

type State = { source: string | null; chips: { key: string; label: string }[] };

/** «Откуда узнали?»: один тап, ответ сохраняется сразу; повторный тап по выбранному снимает ответ. Для записи Polar, замера HomeStory и сделки. */
export function HowFoundChips({ entityType, entityId, readOnly = false }: { entityType: "booking" | "order" | "deal"; entityId: string; readOnly?: boolean }) {
  const [st, setSt] = useState<State | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const q = `entityType=${entityType}&entityId=${entityId}`;
  useEffect(() => {
    let live = true;
    api<State>(`/api/how-found?${q}`).then((r) => { if (live) setSt(r); }).catch((e) => { if (live) setErr(errorMessage(e)); });
    return () => { live = false; };
  }, [q]);
  async function pick(key: string) {
    if (!st || busy || readOnly) return;
    setBusy(true); setErr(null);
    try { setSt(await api<State>("/api/how-found", { method: "PUT", body: { entityType, entityId, source: st.source === key ? null : key } })); }
    catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  }
  if (!st) return err ? <p role="alert" className="text-sm text-bad-text">{err}</p> : <p className="text-sm text-muted">{t("common.common.zagruzka")}</p>;
  return (
    <div role="group" aria-label={t("common.common.otkudaUznali")} className="space-y-1.5">
      <div className="flex flex-wrap gap-1.5">
        {st.chips.map((c) => {
          const on = st.source === c.key;
          return (
            <button key={c.key} type="button" aria-pressed={on} disabled={busy || readOnly} onClick={() => pick(c.key)}
              className={clsx("min-h-9 rounded-full border px-3 text-sm transition disabled:opacity-60", on ? "border-primary bg-primary/10 font-semibold text-primary" : "border-line bg-surface text-ink-2 hover:border-primary/50")}>
              {c.label}
            </button>
          );
        })}
      </div>
      {err && <p role="alert" className="text-sm text-bad-text">{err}</p>}
    </div>
  );
}
