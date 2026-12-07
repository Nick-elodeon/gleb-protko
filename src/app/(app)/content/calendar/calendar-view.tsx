import { getScope, scopeBiz } from "@/lib/scope";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { CalendarPage } from "@/components/content/cal/calendar-page";

const BRAND_NAME = { polar: "Polar", homestory: "HomeStory" } as const;

/**
 * Календарь контента (как в Social Assist): Неделя / Месяц / День / Список, фильтры, панель дня, быстрое добавление идеи,
 * перенос мышью, клавишами и шторкой. Живёт на `/content/plan?view=calendar`; `/content/calendar` — тот же экран.
 * Данные приходят клиентом из `/api/content/calendar` (диапазон по виду), вид и фильтры лежат в адресе.
 */
export async function CalendarView() {
  const biz = scopeBiz(await getScope());
  const session = await getSession();
  const canWrite = biz.some((b) => can(session, "content.write", { business: b }));
  return <CalendarPage brands={biz.map((slug) => ({ slug, name: BRAND_NAME[slug] }))} canCreate={canWrite} />;
}
