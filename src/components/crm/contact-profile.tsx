"use client";
import { useRouter } from "next/navigation";
import { PropertyList, PropertyRow } from "@/components/ui/property";
import { toRigaLocalInput } from "@/components/ui/datetime";
import { saveContactProfile, type ProfileInput } from "@/app/(app)/crm/contacts/[id]/actions";
import { t } from "@/i18n";

const FIELDS: { key: keyof Omit<ProfileInput, "birthday">; label: string; multiline?: boolean }[] = [
  { key: "tone", get label() { return t("clients.common.ton"); } },
  { key: "best_time", get label() { return t("clients.common.luchsheeVremya"); } },
  { key: "decision_maker", get label() { return t("clients.common.ktoReshaet"); } },
  { key: "occasion", get label() { return t("clients.common.povod"); } },
  { key: "team_note", get label() { return t("clients.contactProfile.dlyaKomandy"); }, multiline: true },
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
    <PropertyList title={t("clients.common.profil")}>
      {FIELDS.map((f) => (
        <PropertyRow key={f.key} label={f.label} value={cur[f.key] || null} multiline={f.multiline} locked={locked} lockedReason={t("clients.contactProfile.netPravNaPravku")}
          onSave={(v) => save({ [f.key]: v ?? "" })} />
      ))}
      <PropertyRow kind="date" label={t("clients.contactProfile.denRozhdeniya")} value={birthday} locked={locked} onSave={(v) => save({ birthday: v ? (toRigaLocalInput(v) || "").split("T")[0] || null : null })} />
    </PropertyList>
  );
}
