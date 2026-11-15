"use client";
import { useRouter } from "next/navigation";
import { PropertyList, PropertyRow } from "@/components/ui/property";
import { toRigaLocalInput } from "@/components/ui/datetime";
import { saveContactProfile, type ProfileInput } from "@/app/(app)/crm/contacts/[id]/actions";

const FIELDS: { key: keyof Omit<ProfileInput, "birthday">; label: string; multiline?: boolean }[] = [
  { key: "tone", label: "Тон" },
  { key: "best_time", label: "Лучшее время" },
  { key: "decision_maker", label: "Кто решает" },
  { key: "occasion", label: "Повод" },
  { key: "team_note", label: "Для команды", multiline: true },
];

/** Профиль клиента вручную: каждое поле правится на месте и сохраняется сразу (с историей изменений). */
export function ContactProfile({ contactId, profile, birthday, locked }: { contactId: string; profile: Partial<Record<string, string>>; birthday: string | null; locked?: boolean }) {
  const router = useRouter();
  const cur: ProfileInput = { tone: profile.tone ?? "", best_time: profile.best_time ?? "", decision_maker: profile.decision_maker ?? "", occasion: profile.occasion ?? "", team_note: profile.team_note ?? "", birthday };
  const save = async (patch: Partial<ProfileInput>) => {
    const r = await saveContactProfile(contactId, { ...cur, ...patch });
    if (!r.ok) throw new Error(r.error);
    router.refresh();
  };
  return (
    <PropertyList title="Профиль">
      {FIELDS.map((f) => (
        <PropertyRow key={f.key} label={f.label} value={cur[f.key] || null} multiline={f.multiline} locked={locked} lockedReason="Нет прав на правку"
          onSave={(v) => save({ [f.key]: v ?? "" })} />
      ))}
      <PropertyRow kind="date" label="День рождения" value={birthday} locked={locked} onSave={(v) => save({ birthday: v ? (toRigaLocalInput(v) || "").split("T")[0] || null : null })} />
    </PropertyList>
  );
}
