import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getSetting } from "@/lib/settings";
import { openLinkPage } from "@/lib/links";
import { MEASURE_WINDOWS, slotDays, slotValue } from "@/lib/orders-public/measure";
import { Banner, ContactBlock, Field, INPUT } from "@/lib/orders-public/ui";
import { Honeypot, LinkGoneView, PublicButton, PublicCard, PublicShell } from "../../_components/shell";

export const metadata = { title: "Замер" };

/**
 * `/measure/<token>` — клиент выбирает удобные окна для замера и оставляет адрес/комментарий (4A).
 * Ничего не бронируется: менеджер получает задачу «Согласовать замер» и подтверждает время. Без клиентского JS.
 */
export default async function MeasurePage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ sent?: string }> }) {
  const { token } = await params;
  const sent = (await searchParams).sent;
  const r = await openLinkPage(token, "measure", { count: !sent });
  if (!r.ok) return <LinkGoneView />;
  // Минимум данных клиента: только первое имя; адрес не подставляем (ссылка может уйти не тому человеку).
  let firstName = "";
  if (r.link.contactId) {
    const [c] = await db().select({ name: schema.contacts.name }).from(schema.contacts).where(eq(schema.contacts.id, r.link.contactId));
    firstName = (c?.name ?? "").trim().split(/\s+/)[0] ?? "";
  }
  const company = await getSetting("homestory.company");
  const days = slotDays();
  return (
    <PublicShell business="homestory" lang="ru">
      <div className="space-y-5 pb-4">
        <div>
          <h1 className="text-[24px] font-bold leading-tight tracking-[-0.01em] sm:text-[28px]">Замер: удобное время</h1>
          <p className="mt-2 text-[16px] text-ink-2">{firstName ? `${firstName}, отметьте` : "Отметьте"} окна, когда вам удобно принять замерщика, и оставьте адрес. Мы свяжемся и подтвердим точное время.</p>
        </div>
        {sent === "submit" ? (
          <Banner tone="ok"><p className="font-semibold">Спасибо, пожелания получены</p><p className="mt-1 text-ink-2">Менеджер свяжется с вами и подтвердит время замера. Если планы изменятся, отправьте форму ещё раз.</p></Banner>
        ) : (
          <form method="post" action={`/measure/${token}/submit`} className="relative space-y-5">
            <Honeypot />
            <PublicCard className="!p-0">
              <fieldset>
                <legend className="px-4 pt-4 text-[18px] font-bold sm:px-5">Удобные окна</legend>
                <p className="px-4 pb-2 text-[14px] text-muted sm:px-5">Время по Риге. Можно отметить несколько.</p>
                <ul className="divide-y divide-line">
                  {days.map((d) => (
                    <li key={d.date} className="px-4 py-3 sm:px-5">
                      <div className="mb-2 text-[15px] font-semibold"><span className="uppercase text-muted">{d.weekday}</span> {d.label}</div>
                      <div className="grid grid-cols-3 gap-2">
                        {MEASURE_WINDOWS.map((w) => (
                          <label key={w.key} className="cursor-pointer">
                            <input type="checkbox" name="slot" value={slotValue(d.date, w.key)} className="peer sr-only" />
                            <span className="flex min-h-[48px] flex-col items-center justify-center rounded-xl border border-line bg-white px-1 text-center text-[14px] leading-tight peer-checked:border-home peer-checked:bg-home peer-checked:text-white peer-focus-visible:ring-2 peer-focus-visible:ring-home/40">
                              <span className="font-semibold">{w.label}</span><span className="text-[12px] opacity-80">{w.range}</span>
                            </span>
                          </label>
                        ))}
                      </div>
                    </li>
                  ))}
                </ul>
              </fieldset>
            </PublicCard>
            <PublicCard className="space-y-4">
              <Field label="Адрес замера" hint="(улица, дом, квартира, город)"><input name="address" required minLength={5} maxLength={300} autoComplete="street-address" className={INPUT} /></Field>
              <Field label="Комментарий" hint="(необязательно)"><textarea name="comment" maxLength={1000} rows={3} placeholder="Код домофона, этаж, сколько окон, что важно" className={INPUT} /></Field>
            </PublicCard>
            <PublicButton business="homestory" type="submit">Отправить пожелания</PublicButton>
          </form>
        )}
        <ContactBlock title="Удобнее по телефону?" phone={company.phone} call="Позвонить" write="WhatsApp" />
      </div>
    </PublicShell>
  );
}
