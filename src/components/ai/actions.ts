"use server";
/** Server actions of `HumanStep`: save the form, «Пусть сделает ИИ», «Скопировать задание для ИИ», cancel. */
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { getSession } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { userActor } from "@/lib/mutate";
import { submitManualStep, requestAiForStep, copyTaskForAi, cancelManualStep, mayActOnStep } from "@/lib/ai";

export type StepActionResult<T = undefined> =
  | { ok: true; data?: T }
  | { ok: false; error: string; issues?: { path: string; message: string }[] };

async function guard(taskId: string) {
  const s = await getSession();
  if (!s) throw Object.assign(new Error("Войдите заново: сессия закончилась."), { httpStatus: 401 });
  const [t] = await db().select().from(schema.tasks).where(eq(schema.tasks.id, taskId));
  if (!t) throw Object.assign(new Error("Шаг не найден: возможно, его уже удалили."), { httpStatus: 404 });
  if (!mayActOnStep(s, t)) throw Object.assign(new Error("Этот шаг назначен другому сотруднику."), { httpStatus: 403 });
  return { s, t };
}

function fail(e: unknown): { ok: false; error: string; issues?: { path: string; message: string }[] } {
  const err = e as Error & { extra?: { issues?: { path: string; message: string }[] }; httpStatus?: number };
  const known = typeof err.httpStatus === "number" && err.httpStatus < 500;
  if (!known) console.error(e);
  return { ok: false, error: known ? err.message : "Не получилось сохранить. Попробуйте ещё раз.", issues: err.extra?.issues };
}

export async function submitStepAction(taskId: string, values: unknown): Promise<StepActionResult> {
  try {
    const { s } = await guard(taskId);
    await submitManualStep(taskId, values, userActor(s.userId));
    revalidatePath("/decisions"); revalidatePath("/tasks");
    return { ok: true };
  } catch (e) { return fail(e); }
}

export async function askAiAction(taskId: string): Promise<StepActionResult<{ draft: unknown } | { reason: string }>> {
  try {
    const { s } = await guard(taskId);
    const r = await requestAiForStep(taskId, userActor(s.userId));
    if (r.mode === "ai") return { ok: true, data: { draft: r.output } };
    return { ok: false, error: r.reasonText ?? "ИИ сейчас недоступен — заполните вручную." };
  } catch (e) { return fail(e); }
}

export async function copyForAiAction(taskId: string): Promise<StepActionResult<{ text: string }>> {
  try {
    await guard(taskId);
    return { ok: true, data: { text: await copyTaskForAi(taskId) } };
  } catch (e) { return fail(e); }
}

export async function cancelStepAction(taskId: string): Promise<StepActionResult> {
  try {
    const { s } = await guard(taskId);
    await cancelManualStep(taskId, userActor(s.userId));
    revalidatePath("/decisions");
    return { ok: true };
  } catch (e) { return fail(e); }
}
