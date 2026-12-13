"use server";
import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/auth";
import { chooseIdeaBusiness } from "@/lib/content/d/idea-business";

export async function chooseBusinessAction(ideaId: string, business: string): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await chooseIdeaBusiness(await requireSession("viewer"), ideaId, business);
    revalidatePath("/content/plan");
    return { ok: true };
  } catch (e) { return { ok: false, error: e instanceof Error && e.message ? e.message : "Не удалось сохранить бизнес." }; }
}
