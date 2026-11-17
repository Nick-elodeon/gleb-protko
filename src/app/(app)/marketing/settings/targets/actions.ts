"use server";
/** Сохранение целей бизнеса. Права и проверка значений — в `saveTargets` (владелец; `marketing.targets.write`). */
import { revalidatePath } from "next/cache";
import { getSession, HttpError } from "@/lib/auth";
import { saveTargets, TargetsInput } from "@/lib/marketing/targets";
import { UserError } from "@/lib/crm/errors";

export type SaveResult = { ok: true } | { ok: false; error: string };

export async function saveTargetsAction(business: string, input: unknown): Promise<SaveResult> {
  try {
    const s = await getSession();
    if (!s) return { ok: false, error: "Войдите заново: сессия закончилась." };
    if (business !== "polar" && business !== "homestory") return { ok: false, error: "Выберите бизнес: Polar или HomeStory." };
    await saveTargets(s, business, TargetsInput.parse(input));
    revalidatePath("/marketing");
    revalidatePath("/marketing/settings/targets");
    return { ok: true };
  } catch (e) {
    if (e instanceof HttpError || e instanceof UserError) return { ok: false, error: e.message };
    if (e instanceof Error && e.name === "ZodError") return { ok: false, error: "Проверьте значения: суммы не отрицательные, маржа от 0 до 100 %." };
    console.error("[targets]", (e as Error).message);
    return { ok: false, error: "Не удалось сохранить. Попробуйте ещё раз." };
  }
}
