"use client";
/**
 * Режим изменений кабинета (M3-13): off → test → live; пометка «тестовый кабинет». Every switch asks the 2FA code (the server checks it,
 * and `live` needs a passed test change on the platform). Nothing here sends anything to a cabinet.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api, errorMessage } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";

type Acc = { id: string; name: string; platform: string; mode: "off" | "test" | "live"; isTest: boolean };
const MODE: Record<Acc["mode"], string> = { off: "Выключено", test: "Только тест", live: "Боевой" };

export function AccountModes({ accounts, actionsOn }: { accounts: Acc[]; actionsOn: boolean }) {
  const router = useRouter(); const toast = useToast();
  const [code, setCode] = useState("");
  async function send(id: string, body: object) {
    try { await api(`/api/ads/accounts/${id}`, { method: "POST", body: { ...body, code: code || undefined } }); toast.ok("Сохранено"); setCode(""); router.refresh(); } catch (e) { toast.error(errorMessage(e)); }
  }
  return (
    <section className="card space-y-3 p-4" aria-label="Изменения в кабинетах">
      <h2 className="h2">Изменения в кабинетах</h2>
      <p className="text-sm text-muted">{actionsOn ? "Изменения в рекламе включены." : "Изменения в рекламе сейчас выключены: ничего не готовится и не отправляется. Включает владелец."} Сначала тест (тестовый кабинет или кампания с пометкой «тест»), потом боевой режим. Каждое переключение — с кодом из приложения.</p>
      <label className="block text-sm" htmlFor="acc-code">Код 2FA</label>
      <input id="acc-code" className="input min-h-[44px] w-40" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} />
      <ul className="divide-y divide-line">
        {accounts.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
            <span className="font-semibold">{a.name}</span><span className="text-muted">{a.platform} · {MODE[a.mode]}{a.isTest ? " · тестовый" : ""}</span>
            {(["off", "test", "live"] as const).filter((m) => m !== a.mode).map((m) => <button key={m} type="button" className="btn-ghost min-h-[44px]" onClick={() => send(a.id, { action: "mode", mode: m })}>{MODE[m]}</button>)}
            <button type="button" className="btn-ghost min-h-[44px]" onClick={() => send(a.id, { action: "test_account", isTest: !a.isTest })}>{a.isTest ? "Снять «тест»" : "Пометить тестовым"}</button>
          </li>
        ))}
      </ul>
    </section>
  );
}
