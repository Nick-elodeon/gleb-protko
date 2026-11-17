"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";
import { DATA_RETENTION_LIMITS } from "@/lib/data/retention-config";
import { logRequestAction, updateRequestAction, saveRetentionSettingsAction, runRetentionDryRunAction } from "@/lib/data/actions";

const KINDS = [["export", "Выгрузка данных"], ["erase", "Стирание данных"], ["restrict", "Ограничение обработки"], ["other", "Другое"]] as const;
const CHANNELS = [["email", "Почта"], ["whatsapp", "WhatsApp"], ["instagram", "Instagram"], ["telegram", "Telegram"], ["phone", "Телефон"], ["in_person", "Лично"], ["other", "Другое"]] as const;

export function RequestForm({ contacts }: { contacts: { id: string; name: string }[] }) {
  const toast = useToast();
  const router = useRouter();
  const { busy, run } = useSubmit();
  const [kind, setKind] = useState<string>("export");
  const [contactId, setContactId] = useState("");
  const [channel, setChannel] = useState<string>("email");
  const [receivedAt, setReceivedAt] = useState(() => new Date().toISOString().slice(0, 10));
  const [note, setNote] = useState("");
  const [idc, setIdc] = useState(false);
  return (
    <form className="card space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); run(async () => {
      const r = await logRequestAction({ kind: kind as never, contactId: contactId || null, channel: channel as never, receivedAt, note: note.trim() || undefined, identityChecked: idc });
      if (!r.ok) { toast.error(new Error(r.error), "Не удалось записать запрос"); return; }
      toast.ok("Запрос записан, напоминание создано"); setNote(""); router.refresh();
    }); }}>
      <h3 className="text-sm font-semibold">Записать запрос клиента</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block"><span className="label">Что просит</span><select className="input w-full min-h-[44px]" value={kind} onChange={(e) => setKind(e.target.value)}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label className="block"><span className="label">Клиент</span><select className="input w-full min-h-[44px]" value={contactId} onChange={(e) => setContactId(e.target.value)}><option value="">не выбран</option>{contacts.map((c) => <option key={c.id} value={c.id}>{c.name || "Без имени"}</option>)}</select></label>
        <label className="block"><span className="label">Канал</span><select className="input w-full min-h-[44px]" value={channel} onChange={(e) => setChannel(e.target.value)}>{CHANNELS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label className="block"><span className="label">Дата получения</span><input type="date" className="input w-full min-h-[44px]" value={receivedAt} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setReceivedAt(e.target.value)} required /></label>
      </div>
      <label className="block"><span className="label">Заметка (без лишних личных данных)</span><input className="input w-full min-h-[44px]" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} /></label>
      <label className="flex min-h-[44px] items-center gap-2 text-sm"><input type="checkbox" className="h-5 w-5" checked={idc} onChange={(e) => setIdc(e.target.checked)} />Личность проверена</label>
      <button className="btn-primary min-h-[44px] w-full sm:w-auto" disabled={busy}>{busy ? "Записываем…" : "Записать"}</button>
    </form>
  );
}

export function RequestStatus({ id, status, kind, identityChecked }: { id: string; status: string; kind: string; identityChecked: boolean }) {
  const toast = useToast();
  const router = useRouter();
  const { busy, run } = useSubmit();
  const set = (patch: Parameters<typeof updateRequestAction>[1]) => run(async () => {
    const r = await updateRequestAction(id, patch);
    if (!r.ok) { toast.error(new Error(r.error), "Не удалось обновить"); return; }
    router.refresh();
  });
  const closed = status === "done" || status === "rejected";
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label className="flex min-h-[44px] items-center gap-2 text-sm"><input type="checkbox" className="h-5 w-5" checked={identityChecked} disabled={busy} onChange={(e) => set({ identityChecked: e.target.checked })} />личность проверена</label>
      {!closed && status === "received" && <button type="button" className="btn-ghost min-h-[44px]" disabled={busy} onClick={() => set({ status: "in_progress" })}>Взять в работу</button>}
      {!closed && kind !== "erase" && <button type="button" className="btn-ghost min-h-[44px]" disabled={busy} onClick={() => set({ status: "done" })}>Выполнен</button>}
      {!closed && <button type="button" className="btn-ghost min-h-[44px]" disabled={busy} onClick={() => set({ status: "rejected" })}>Отклонить</button>}
      {kind === "erase" && !closed && <span className="text-xs text-muted">Стирание закрывается само после решения в «Решениях».</span>}
    </div>
  );
}

export function RetentionSettings({ cfg }: { cfg: { enabled: boolean; conversationsMonths: number; waiversMonths: number; leadsMonths: number; requestDays: number; reminderDays: number } }) {
  const toast = useToast();
  const router = useRouter();
  const { busy, run } = useSubmit();
  const [v, setV] = useState({ ...cfg });
  const keys = ["conversationsMonths", "leadsMonths", "waiversMonths", "requestDays", "reminderDays"] as const;
  return (
    <div className="space-y-3">
      <form className="card space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); run(async () => {
        const r = await saveRetentionSettingsAction(v);
        if (!r.ok) { toast.error(new Error(r.error), "Не удалось сохранить"); return; }
        toast.ok("Сроки сохранены"); router.refresh();
      }); }}>
        <label className="flex min-h-[44px] items-center gap-2 text-sm"><input type="checkbox" className="h-5 w-5" checked={v.enabled} onChange={(e) => setV({ ...v, enabled: e.target.checked })} />Каждую ночь проверять сроки и готовить отчёт (ничего не удаляется без вашего решения)</label>
        <div className="grid gap-3 sm:grid-cols-2">{keys.map((k) => (
          <label key={k} className="block"><span className="label">{DATA_RETENTION_LIMITS[k].label}</span>
            <input type="number" inputMode="numeric" className="input w-full min-h-[44px]" min={DATA_RETENTION_LIMITS[k].min} max={DATA_RETENTION_LIMITS[k].max} value={v[k]} onChange={(e) => setV({ ...v, [k]: Number(e.target.value) })} /></label>))}</div>
        <button className="btn-primary min-h-[44px] w-full sm:w-auto" disabled={busy}>Сохранить сроки</button>
      </form>
      <button type="button" className="btn-ghost min-h-[44px]" disabled={busy} onClick={() => run(async () => {
        const r = await runRetentionDryRunAction();
        if (!r.ok) { toast.error(new Error(r.error), "Проверка не удалась"); return; }
        toast.ok(r.status === "empty" ? "Просроченных данных нет" : r.status === "disabled" ? "Проверка выключена" : r.status === "exists" ? "Отчёт на сегодня уже есть" : `Отчёт готов: позиций ${r.items}. Решение в «Решениях»`);
        router.refresh();
      })}>Проверить сейчас (ничего не удаляется)</button>
    </div>
  );
}
