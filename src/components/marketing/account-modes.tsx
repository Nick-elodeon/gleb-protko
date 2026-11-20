"use client";
/**
 * Режим изменений кабинета (M3-13): off → test → live; пометка «тестовый кабинет». Every switch asks the 2FA code (the server checks it,
 * and `live` needs a passed test change on the platform). Nothing here sends anything to a cabinet.
 */
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, errorMessage } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";

export type CapsRow = { business: string; name: string; ok: boolean; line: string; text: string | null; href: string };
type Acc = { id: string; name: string; platform: string; mode: "off" | "test" | "live"; isTest: boolean };
const MODE: Record<Acc["mode"], string> = { off: "Выключено", test: "Только тест", live: "Боевой" };

export function AccountModes({ accounts, actionsOn, caps = [] }: { accounts: Acc[]; actionsOn: boolean; caps?: CapsRow[] }) {
  const router = useRouter(); const toast = useToast();
  const [code, setCode] = useState("");
  async function send(id: string, body: object) {
    try { await api(`/api/ads/accounts/${id}`, { method: "POST", body: { ...body, code: code || undefined } }); toast.ok("Сохранено"); setCode(""); router.refresh(); } catch (e) { toast.error(errorMessage(e)); }
  }
  async function sw(on: boolean) {
    try { await api("/api/ads/actions-switch", { method: "POST", body: { on, code: code || undefined } }); toast.ok(on ? "Изменения в рекламе включены" : "Изменения в рекламе выключены"); setCode(""); router.refresh(); } catch (e) { toast.error(errorMessage(e)); }
  }
  const allOk = caps.length > 0 && caps.every((c) => c.ok);
  return (
    <section className="card space-y-3 p-4" aria-label="Изменения в кабинетах">
      <h2 className="h2">Изменения в кабинетах</h2>
      <p className="text-sm text-muted">{actionsOn ? "Изменения в рекламе включены." : "Изменения в рекламе сейчас выключены: ничего не готовится и не отправляется. Включает владелец."} Сначала тест (тестовый кабинет или кампания с пометкой «тест»), потом боевой режим.</p>
      {caps.length > 0 && (
        <div className="space-y-1.5 text-sm" data-testid="ads-caps">
          <p className="font-semibold">Потолки расходов</p>
          <ul className="space-y-1">{caps.map((c) => (
            <li key={c.business}><span className={c.ok ? "text-ink-2" : "text-ink"}>{c.line}</span>
              {c.text && <><span className="mt-0.5 block text-muted">{c.text}</span><Link href={c.href} className="link">Задать потолок</Link></>}</li>))}
          </ul>
          {!actionsOn && allOk && <button type="button" className="btn-primary min-h-[44px]" onClick={() => sw(true)}>Разрешить менять рекламу</button>}
          {actionsOn && <button type="button" className="btn-ghost min-h-[44px]" onClick={() => sw(false)}>Запретить менять рекламу</button>}
        </div>
      )}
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
