"use server";
/** Профиль клиента вручную (1D.4): тон, лучшее время, кто решает, повод, заметка для команды, день рождения. Пишет аудит. */
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { schema } from "@/lib/db";
import type { ContactProfile } from "@/lib/db/schema";
import { requireSession } from "@/lib/auth";
import { diff, mutate, userActor, withTx } from "@/lib/mutate";
import { t } from "@/i18n";
import { withUserLocale } from "@/i18n/server";

export type ProfileInput = { tone: string; best_time: string; decision_maker: string; occasion: string; team_note: string; birthday: string | null };
export type ActionResult = { ok: true } | { ok: false; error: string };

const S = () => z.object({
  tone: z.string().trim().max(120), best_time: z.string().trim().max(120), decision_maker: z.string().trim().max(120),
  occasion: z.string().trim().max(200), team_note: z.string().trim().max(2000),
  birthday: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, t("clients.contactsId.denRozhdeniyaDataV")).nullable(),
});

async function saveContactProfileImpl(contactId: string, input: ProfileInput): Promise<ActionResult> {
  try {
    const s = await requireSession("staff");
    const id = z.string().uuid().parse(contactId);
    const p = S().parse(input);
    await withTx(async (tx) => {
      const [cur] = await tx.select({ profile: schema.contacts.profile, birthday: schema.contacts.birthday }).from(schema.contacts).where(eq(schema.contacts.id, id));
      if (!cur) throw new Error(t("clients.idActions.klientNeNaydenVozmozhno"));
      const profile: ContactProfile = { ...cur.profile };
      for (const k of ["tone", "best_time", "decision_maker", "occasion", "team_note"] as const) { if (p[k]) profile[k] = p[k]; else delete profile[k]; }
      const changes = { ...diff(cur.profile as Record<string, unknown>, profile as Record<string, unknown>, ["tone", "best_time", "decision_maker", "occasion", "team_note"]), ...diff({ birthday: cur.birthday }, { birthday: p.birthday }) };
      if (!Object.keys(changes).length) return;
      await tx.update(schema.contacts).set({ profile, birthday: p.birthday }).where(eq(schema.contacts.id, id));
      await mutate(tx, { entityType: "contact", entityId: id, actor: userActor(s.userId), changes: Object.fromEntries(Object.entries(changes).map(([k, v]) => [k === "birthday" ? k : `profile.${k}`, v])) });
    });
    revalidatePath(`/crm/contacts/${id}`);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof z.ZodError ? e.issues.map((i) => i.message).join("; ") : e instanceof Error ? e.message : t("common.common.neUdalosSohranit") };
  }
}

export async function saveContactProfile(...a: Parameters<typeof saveContactProfileImpl>): ReturnType<typeof saveContactProfileImpl> { return withUserLocale(() => saveContactProfileImpl(...a)); }
