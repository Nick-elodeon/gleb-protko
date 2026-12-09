import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { PLAN_VIEW_COOKIE, planViewHref, rememberedPlanView } from "@/lib/content/wp4/plan-view";
// «Маркетинг → Контент» открывает тот вид «Плана», которым пользовались последним (по умолчанию календарь); согласования живут в «Решениях».
export default async function Content() { redirect(planViewHref(rememberedPlanView((await cookies()).get(PLAN_VIEW_COOKIE)?.value))); }
