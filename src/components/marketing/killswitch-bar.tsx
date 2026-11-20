"use client";
/** Аварийный стоп (M3-1, F.1, P2-1(г)): set in two taps with a reason, no code; release only by the owner with a 2FA code. */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api, errorMessage } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";

const NAME: Record<string, string> = { polar: "Polar", homestory: "HomeStory" };

export function KillSwitchBar({ items, owner, canSet }: { items: { business: string; on: boolean; reason: string }[]; owner: boolean; canSet: boolean }) {
  const router = useRouter(); const toast = useToast();
  const [ask, setAsk] = useState<string | null>(null); const [reason, setReason] = useState(""); const [code, setCode] = useState("");
  async function send(body: object, ok: string) {
    try { await api("/api/ads/killswitch", { method: "POST", body }); toast.ok(ok); setAsk(null); setReason(""); setCode(""); router.refresh(); } catch (e) { toast.error(errorMessage(e)); }
  }
  return (
    <section aria-label="Аварийный стоп" className="flex flex-wrap gap-2">
      {items.map((i) => (
        <div key={i.business} className={i.on ? "card border-bad/50 p-3 text-sm" : "card p-3 text-sm"}>
          <span className="font-semibold">{NAME[i.business] ?? i.business}: </span>
          {i.on ? <span className="text-bad-text">стоп включён ({i.reason}). Можно только ставить на паузу.</span> : <span className="text-muted">реклама работает</span>}
          {!i.on && canSet && ask !== i.business && <button type="button" className="btn-ghost ml-2 min-h-[44px]" onClick={() => setAsk(i.business)}>Стоп</button>}
          {!i.on && ask === i.business && (
            <form className="mt-2 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); send({ action: "set", scope: i.business, reason }, "Стоп включён"); }}>
              <label className="sr-only" htmlFor={`stop-${i.business}`}>Причина стопа</label>
              <input id={`stop-${i.business}`} className="input min-h-[44px] flex-1" required minLength={3} placeholder="Причина" value={reason} onChange={(e) => setReason(e.target.value)} />
              <button className="btn-primary min-h-[44px]" type="submit" disabled={reason.trim().length < 3}>Остановить изменения</button>
            </form>
          )}
          {i.on && owner && (
            <form className="mt-2 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); send({ action: "release", scope: i.business, code: code || undefined }, "Стоп снят"); }}>
              <label className="sr-only" htmlFor={`rel-${i.business}`}>Код из приложения</label>
              <input id={`rel-${i.business}`} className="input min-h-[44px] w-32" inputMode="numeric" autoComplete="one-time-code" placeholder="Код из приложения" value={code} onChange={(e) => setCode(e.target.value)} />
              <button className="btn-ghost min-h-[44px]" type="submit">Снять стоп</button>
            </form>
          )}
        </div>
      ))}
    </section>
  );
}
