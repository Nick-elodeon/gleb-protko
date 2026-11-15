"use client";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api-client";
import { PropertyList, PropertyRow } from "@/components/ui/property";

/** Свойства сделки с правкой на месте: сумма, название, ожидаемая дата, ответственный (PATCH /api/deals/:id). Остальное — только чтение. */
export function DealProps({ id, title, valueCents, expectedAt, source, owner, ownerId, people, stage, canEdit }: {
  id: string; title: string; valueCents: number; expectedAt: string | null; source: string | null; owner: string | null; ownerId: string | null; people: { value: string; label: string }[]; stage: string; canEdit: boolean;
}) {
  const router = useRouter();
  const save = async (body: Record<string, unknown>) => { await api(`/api/deals/${id}`, { method: "PATCH", body }); router.refresh(); };
  const lock = !canEdit;
  return (
    <PropertyList title="Свойства">
      <PropertyRow label="Этап" value={stage} locked lockedReason="Этап меняется полосой этапов" onSave={() => undefined} />
      <PropertyRow label="Название" value={title} locked={lock} validate={(v) => (v.trim() ? null : "Название не может быть пустым")} onSave={(v) => save({ title: (v ?? "").trim() })} />
      <PropertyRow kind="money" label="Сумма" value={valueCents} locked={lock} onSave={(c) => save({ value: (c ?? 0) / 100 })} />
      <PropertyRow kind="datetime" label="Следующий шаг" value={expectedAt} locked={lock} placeholder="Назначить дату" onSave={(v) => save({ expectedAt: v })} />
      <PropertyRow label="Источник" value={source} locked lockedReason="Источник ставится при создании" onSave={() => undefined} />
      <PropertyRow kind="user" label="Ответственный" value={ownerId} options={people} clearable locked={lock} onSave={(v) => save({ ownerId: v })} />
    </PropertyList>
  );
}
