"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";
import { InfoTip } from "@/components/ui/info-tip";

export type ExecutorOption = { id: string; name: string; email: string };

/** «Исполнитель»: кому уходят задачи по кнопке «Передать исполнителю». Только владелец-настройщик с доступом в панель. */
export function ExecutorPicker({ options, current }: { options: ExecutorOption[]; current: string | null }) {
  const toast = useToast();
  const router = useRouter();
  const { busy, run } = useSubmit();
  const [value, setValue] = useState(current ?? "");
  const save = (next: string) => run(async () => {
    try {
      await api("/api/settings", { method: "POST", body: { section: "executor", userId: next || null } });
      setValue(next);
      toast.ok(next ? "Исполнитель назначен" : "Исполнитель убран");
      router.refresh();
    } catch (e) { toast.error(e, "Не удалось сохранить исполнителя"); }
  });
  return (
    <section aria-label="Исполнитель" className="card mb-4 space-y-2 p-4">
      <div className="flex items-center gap-1.5">
        <h2 className="h2">Исполнитель</h2>
        <InfoTip text="Человек, которому уходят шаги «Сделайте сами»: пауза в рекламном кабинете, публикация вручную, подключение. Он получает задачу с инструкцией и видит блок «Для настройщика»." label="Что такое исполнитель" />
      </div>
      {options.length === 0 ? (
        <p className="text-body text-muted">Нужен человек с ролью владельца. Добавьте его ниже.</p>
      ) : (
        <label className="block">
          <span className="label">Кому передавать шаги</span>
          <select className="input max-w-sm" value={value} disabled={busy} onChange={(e) => void save(e.target.value)}>
            <option value="">Никому</option>
            {options.map((o) => <option key={o.id} value={o.id}>{o.name || o.email}</option>)}
          </select>
        </label>
      )}
      {!value && options.length > 0 && <p className="text-small text-muted">Пока никого нет: кнопка «Передать исполнителю» подскажет выбрать.</p>}
    </section>
  );
}
