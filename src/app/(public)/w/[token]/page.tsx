import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { openLinkPage, normLang, type PublicLang } from "@/lib/links";
import { WAIVER_ITEMS, WAIVER_STRINGS, WAIVER_VERSION } from "@/lib/health/waiver-text";
import { fmt } from "@/lib/format";
import { Honeypot, LinkGoneView, PublicButton, PublicCard, PublicShell } from "../../_components/shell";

export const metadata = { title: "Анкета здоровья" };

const s = (lang: PublicLang, key: keyof typeof WAIVER_STRINGS) => WAIVER_STRINGS[key][lang] ?? WAIVER_STRINGS[key].ru;

/**
 * `/w/<token>` — health questionnaire (4C). Server component, a plain `method="post"` form, no client JS (works on a phone in
 * ~30 seconds): everything is «no» by default as one block; «yes» opens the list (CSS only, `:has()`); name + one checkbox sign.
 * The token is checked by the middleware (the same 410 for unknown / foreign / expired / revoked); nothing about answers is shown back.
 */
export default async function WaiverPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ sent?: string }> }) {
  const { token } = await params;
  const sp = await searchParams;
  const r = await openLinkPage(token, "waiver", { count: !sp.sent });
  if (!r.ok || !r.link.contactId) return <LinkGoneView />;
  const lang = normLang(r.link.lang);
  const signed = Boolean((r.link.data as { signedWaiverId?: string }).signedWaiverId) || sp.sent === "sign";
  const [contact] = await db().select({ name: schema.contacts.name }).from(schema.contacts).where(eq(schema.contacts.id, r.link.contactId));
  const first = (contact?.name ?? "").trim().split(/\s+/)[0] ?? "";
  const startsAt = r.link.refType === "booking" && r.entity.startsAt instanceof Date ? (r.entity.startsAt as Date) : null;

  if (signed) {
    return (
      <PublicShell business="polar" lang={lang}>
        <div role="status" className="rounded-xl border border-ok/30 bg-ok/[0.06] p-4">
          <h1 className="text-[20px] font-bold">{s(lang, "thanks")}</h1>
          <p className="mt-1 text-[15px] text-ink-2">{s(lang, "thanksText")}</p>
        </div>
      </PublicShell>
    );
  }

  return (
    <PublicShell business="polar" lang={lang}>
      <form method="post" action={`/w/${token}/sign`} className="space-y-4" data-testid="waiver-form">
        <Honeypot />
        <input type="hidden" name="v" value={WAIVER_VERSION} />
        <PublicCard>
          <h1 className="text-[22px] font-bold leading-tight">{first ? `${first}, ` : ""}{s(lang, "title").toLowerCase()}</h1>
          {startsAt && <p className="mt-1 text-[15px] text-ink-2">Визит: {fmt(startsAt, "d MMMM, HH:mm")}</p>}
          <p className="mt-2 text-[15px] text-ink-2">{s(lang, "lead")}</p>
          <p className="mt-4 text-[15px] font-semibold">{s(lang, "listTitle")}</p>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-[15px] leading-snug">{WAIVER_ITEMS.map((i) => <li key={i.id}>{i.ru}</li>)}</ul>
        </PublicCard>

        <PublicCard>
          <fieldset className="group/ans space-y-3">
            <legend className="sr-only">{s(lang, "listTitle")}</legend>
            <label className="flex min-h-[56px] cursor-pointer items-center gap-3 rounded-xl border-2 border-line p-3 text-[16px] font-semibold has-[:checked]:border-ok has-[:checked]:bg-ok/[0.06] has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-polar/40">
              <input type="radio" name="answer" value="none" defaultChecked className="h-6 w-6 shrink-0 accent-[rgb(var(--accent))]" />{s(lang, "none")}
            </label>
            <label className="flex min-h-[56px] cursor-pointer items-center gap-3 rounded-xl border-2 border-line p-3 text-[16px] font-semibold has-[:checked]:border-warn has-[:checked]:bg-warn/[0.06] has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-polar/40">
              <input type="radio" name="answer" value="some" id="answer-some" className="h-6 w-6 shrink-0 accent-[rgb(var(--accent))]" />{s(lang, "some")}
            </label>
            <div className="hidden space-y-1 group-has-[#answer-some:checked]/ans:block [@supports(not_selector(:has(*)))]:block">
              <p className="text-[14px] text-muted">{s(lang, "someHint")}</p>
              {WAIVER_ITEMS.map((i) => (
                <label key={i.id} className="flex min-h-[48px] cursor-pointer items-start gap-3 rounded-lg px-1 py-2 text-[15px] leading-snug">
                  <input type="checkbox" name="items" value={i.id} className="mt-0.5 h-6 w-6 shrink-0 accent-[rgb(var(--accent))]" /><span>{i.ru}</span>
                </label>
              ))}
              <label className="mt-2 block text-[14px] text-ink-2">{s(lang, "note")}
                <textarea name="note" rows={2} maxLength={500} className="input mt-1 w-full" autoComplete="off" />
              </label>
            </div>
          </fieldset>
        </PublicCard>

        <PublicCard>
          <label className="block text-[15px] font-semibold" htmlFor="signed-name">{s(lang, "nameLabel")}</label>
          <input id="signed-name" name="name" required minLength={2} maxLength={120} autoComplete="name" className="input mt-1 w-full text-[16px]" />
          <label className="mt-4 flex cursor-pointer items-start gap-3 text-[15px] leading-snug">
            <input type="checkbox" name="agree" required className="mt-0.5 h-6 w-6 shrink-0 accent-[rgb(var(--accent))]" /><span>{s(lang, "agree")}</span>
          </label>
          <p className="mt-3 text-[13px] text-muted">{s(lang, "disclaimer")}</p>
          <div className="mt-4"><PublicButton business="polar" type="submit" className="w-full">{s(lang, "submit")}</PublicButton></div>
        </PublicCard>
      </form>
    </PublicShell>
  );
}
