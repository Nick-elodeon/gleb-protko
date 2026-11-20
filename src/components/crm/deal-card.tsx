"use client";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api-client";
import { PropertyList, PropertyRow } from "@/components/ui/property";
import { t } from "@/i18n";

/** Свойства сделки с правкой на месте: сумма, название, ожидаемая дата, ответственный (PATCH /api/deals/:id). Остальное — только чтение. */
export function DealProps({ id, title, valueCents, expectedAt, source, owner, ownerId, people, stage, canEdit }: {
  id: string; title: string; valueCents: number; expectedAt: string | null; source: string | null; owner: string | null; ownerId: string | null; people: { value: string; label: string }[]; stage: string; canEdit: boolean;
}) {
  const router = useRouter();
  const save = async (body: Record<string, unknown>) => { await api(`/api/deals/${id}`, { method: "PATCH", body }); router.refresh(); };
  const lock = !canEdit;
  return (
    <PropertyList title={t("common.common.svoystva")}>
      <PropertyRow label={t("clients.common.etap")} value={stage} locked lockedReason={t("clients.dealCard.etapMenyaetsyaPolosoyEtapov")} onSave={() => undefined} />
      <PropertyRow label={t("common.common.nazvanie")} value={title} locked={lock} validate={(v) => (v.trim() ? null : t("clients.dealCard.nazvanieNeMozhetByt"))} onSave={(v) => save({ title: (v ?? "").trim() })} />
      <PropertyRow kind="money" label={t("common.common.summa")} value={valueCents} locked={lock} onSave={(c) => save({ value: (c ?? 0) / 100 })} />
      <PropertyRow kind="datetime" label={t("clients.dealCard.sleduyuschiyShag")} value={expectedAt} locked={lock} placeholder={t("clients.dealCard.naznachitDatu")} onSave={(v) => save({ expectedAt: v })} />
      <PropertyRow label={t("clients.common.istochnik")} value={source} locked lockedReason={t("clients.dealCard.istochnikStavitsyaPriSozdanii")} onSave={() => undefined} />
      <PropertyRow kind="user" label={t("common.common.otvetstvennyy")} value={ownerId} options={people} clearable locked={lock} onSave={(v) => save({ ownerId: v })} />
    </PropertyList>
  );
}
