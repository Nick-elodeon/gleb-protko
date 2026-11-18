"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { ConsentBadge } from "@/components/marketing/consent-badge";
import type { PoolCard } from "@/lib/pool/query";

const KIND = { photo: "Фото", video: "Видео", voice: "Голос", text: "Заметка" } as const;
const RIGHTS: Record<string, string> = { own: "свои", third_party: "пересланное", client_ugc_permission: "от клиента", stock_licensed: "сток", unknown: "права неизвестны" };

export function PoolGrid({ initial, nextCursor, query, canWrite, canConsent, tab }: { initial: PoolCard[]; nextCursor: string | null; query: Record<string, string>; canWrite: boolean; canConsent: boolean; tab: string }) {
  const [items, setItems] = useState(initial);
  const [cursor, setCursor] = useState(nextCursor);
  const [open, setOpen] = useState<PoolCard | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const router = useRouter();

  async function more() {
    if (!cursor) return;
    setBusy(true);
    const qs = new URLSearchParams({ ...query, ...(tab === "needs" ? { state: "needs_decision" } : tab === "ready" ? { state: "ready" } : { state: "inbox" }), cursor });
    const r = await fetch(`/api/pool?${qs}`);
    const j = await r.json();
    setBusy(false);
    if (!r.ok) return setErr(j.error ?? "Не загрузилось");
    setItems((x) => [...x, ...j.items]); setCursor(j.nextCursor);
  }
  async function patch(id: string, body: Record<string, unknown>) {
    setErr(null);
    const r = await fetch(`/api/pool/items/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) return setErr(j.error ?? "Не получилось");
    setOpen(null); router.refresh();
    setItems((x) => x.map((c) => (c.id === id ? { ...c, ...j.material, consent: c.consent } : c)));
  }

  return (
    <div>
      {err && <div role="alert" className="mb-3 rounded-lg bg-bad/10 p-3 text-sm text-bad">{err}</div>}
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
        {items.map((c) => (
          <li key={c.id}>
            <button onClick={() => setOpen(c)} className="block w-full overflow-hidden rounded-xl bg-white text-left ring-1 ring-line">
              <div className="aspect-square bg-surface-sunken">
                {c.thumb ? <img src={c.thumb} alt="" loading="lazy" className="h-full w-full object-cover" /> : <div className="flex h-full items-center justify-center p-2 text-center text-xs text-muted">{c.kind === "text" ? (c.title ?? c.body ?? "").slice(0, 80) : KIND[c.kind as keyof typeof KIND]}</div>}
              </div>
              <div className="space-y-1 p-2">
                <div className="flex flex-wrap gap-1"><ConsentBadge purpose="organic" code={c.consent.organic} /><ConsentBadge purpose="paid" code={c.consent.paid} /></div>
                <div className="text-[11px] text-muted">{KIND[c.kind as keyof typeof KIND]} · {RIGHTS[c.rights] ?? c.rights}{c.state === "hold" ? " · на паузе" : ""}</div>
              </div>
            </button>
          </li>
        ))}
      </ul>
      {cursor && <button disabled={busy} onClick={more} className="btn-secondary mt-4 w-full">{busy ? "Загружаю…" : "Ещё"}</button>}

      {open && (
        <div role="dialog" aria-label="Материал" className="fixed inset-x-0 bottom-0 z-40 max-h-[80vh] overflow-y-auto rounded-t-2xl bg-white p-4 shadow-2xl sm:inset-x-auto sm:right-4 sm:w-[380px] sm:rounded-2xl">
          <div className="mb-2 flex items-center justify-between"><div className="font-bold">{KIND[open.kind as keyof typeof KIND]}{open.authorLabel ? ` · ${open.authorLabel}` : ""}</div><button onClick={() => setOpen(null)} aria-label="Закрыть" className="px-2 text-lg">×</button></div>
          {open.thumb && <img src={`/api/pool/${open.id}/preview`} alt="" className="mb-3 max-h-64 w-full rounded-lg object-contain" />}
          {(open.note || open.body) && <p className="mb-2 whitespace-pre-wrap text-sm">{open.note ?? open.body}</p>}
          {open.holdReason && <p className="mb-2 text-sm text-warn">На паузе: {open.holdReason}</p>}
          <div className="mb-3 flex flex-wrap gap-1"><ConsentBadge purpose="organic" code={open.consent.organic} /><ConsentBadge purpose="paid" code={open.consent.paid} /></div>
          {canWrite && (
            <div className="grid grid-cols-2 gap-2">
              <button className="btn-secondary" onClick={() => patch(open.id, { peopleState: "none" })}>Без людей</button>
              <button className="btn-secondary" onClick={() => patch(open.id, { peopleState: "present" })}>Есть люди</button>
              <button className="btn-secondary" onClick={() => patch(open.id, { minorsPossible: !open.minorsPossible })}>{open.minorsPossible ? "Не дети" : "Возможно дети"}</button>
              {open.state === "hold" || open.state === "archived" ? <button className="btn-secondary" onClick={() => patch(open.id, { state: "inbox" })}>Вернуть</button> : <button className="btn-secondary" onClick={() => patch(open.id, { state: "archived" })}>В архив</button>}
              {canConsent && open.rights !== "own" && <button className="btn-primary col-span-2" onClick={() => patch(open.id, { confirmRights: true })}>Подтвердить права</button>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
