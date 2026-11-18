import { and, desc, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { openLinkPage, normLang, type PublicLang } from "@/lib/links";
import { PAID_ADS_TEXT, PAID_ADS_VERSION } from "@/lib/pool/consent-text";
import { Honeypot, LinkGoneView, PublicButton, PublicCard, PublicShell } from "../../_components/shell";

export const metadata = { title: "Согласие на фото в рекламе" };

const UI: Record<"title" | "name" | "agree" | "guardian" | "submit" | "thanks" | "thanksText" | "state" | "revoke" | "revoked" | "revokedText", Record<PublicLang, string>> = {
  title: { ru: "Согласие на использование фото в платной рекламе", lv: "Piekrišana foto izmantošanai apmaksātā reklāmā", en: "Consent to use your photo in paid advertising" },
  name: { ru: "Ваше имя и фамилия", lv: "Jūsu vārds un uzvārds", en: "Your full name" },
  agree: { ru: "Я прочитал(а) текст выше и согласен(на)", lv: "Esmu izlasījis(-usi) tekstu un piekrītu", en: "I have read the text above and I agree" },
  guardian: { ru: "Мне нет 18 лет, согласие даёт мой родитель или опекун", lv: "Man nav 18 gadu, piekrišanu sniedz mans vecāks vai aizbildnis", en: "The person in the photo is under 18; I am their parent or guardian" },
  submit: { ru: "Дать согласие", lv: "Sniegt piekrišanu", en: "Give consent" },
  thanks: { ru: "Спасибо, согласие записано", lv: "Paldies, piekrišana ir saglabāta", en: "Thank you, your consent is recorded" },
  thanksText: { ru: "Вы можете отозвать его в любой момент по этой же ссылке.", lv: "Jūs varat to atsaukt jebkurā laikā, izmantojot šo pašu saiti.", en: "You can withdraw it at any time through this same link." },
  state: { ru: "Сейчас согласие действует.", lv: "Piekrišana pašlaik ir spēkā.", en: "Your consent is currently active." },
  revoke: { ru: "Отозвать согласие", lv: "Atsaukt piekrišanu", en: "Withdraw consent" },
  revoked: { ru: "Согласие отозвано", lv: "Piekrišana atsaukta", en: "Consent withdrawn" },
  revokedText: { ru: "Мы снимем материалы с вашим участием в течение 3 рабочих дней.", lv: "Mēs noņemsim materiālus ar jūsu piedalīšanos 3 darba dienu laikā.", en: "We will take down materials with your participation within 3 working days." },
};

/**
 * `/pc/<token>` — a person's own consent for paid advertising (M1-11, 11-legal §1.4/§1.5). Server component, a plain form. The text is
 * versioned (`paid-ads:v1`), the box is not ticked by default and is not needed for anything else. The same link withdraws the consent.
 */
export default async function PhotoConsentPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ sent?: string }> }) {
  const { token } = await params;
  const sp = await searchParams;
  const r = await openLinkPage(token, "photo_consent", { count: !sp.sent });
  if (!r.ok || !r.link.contactId) return <LinkGoneView />;
  const lang = normLang(r.link.lang);
  const business = (r.link.business ?? "polar") as "polar" | "homestory";
  const [last] = await db().select({ status: schema.consentRecords.status }).from(schema.consentRecords)
    .where(and(eq(schema.consentRecords.contactId, r.link.contactId), eq(schema.consentRecords.purpose, "photo_paid_ads"))).orderBy(desc(schema.consentRecords.createdAt)).limit(1);
  const granted = last?.status === "granted";
  const [contact] = await db().select({ name: schema.contacts.name }).from(schema.contacts).where(eq(schema.contacts.id, r.link.contactId));
  const text = PAID_ADS_TEXT[lang] ?? PAID_ADS_TEXT.ru;

  if (sp.sent === "revoke" || (last?.status === "withdrawn" && sp.sent)) {
    return (
      <PublicShell business={business} lang={lang}>
        <div role="status" className="rounded-xl border border-ok/30 bg-ok/[0.06] p-4">
          <h1 className="text-[20px] font-bold">{UI.revoked[lang]}</h1>
          <p className="mt-1 text-[15px] text-ink-2">{UI.revokedText[lang]}</p>
        </div>
      </PublicShell>
    );
  }
  if (granted) {
    return (
      <PublicShell business={business} lang={lang}>
        <div role="status" className="rounded-xl border border-ok/30 bg-ok/[0.06] p-4">
          <h1 className="text-[20px] font-bold">{UI.thanks[lang]}</h1>
          <p className="mt-1 text-[15px] text-ink-2">{UI.state[lang]} {UI.thanksText[lang]}</p>
        </div>
        <form method="post" action={`/pc/${token}/revoke`} className="mt-4" data-testid="consent-revoke-form">
          <Honeypot />
          <PublicButton business={business} type="submit" className="!bg-ink-2">{UI.revoke[lang]}</PublicButton>
        </form>
      </PublicShell>
    );
  }
  return (
    <PublicShell business={business} lang={lang}>
      <form method="post" action={`/pc/${token}/sign`} className="space-y-4" data-testid="consent-form">
        <Honeypot />
        <input type="hidden" name="v" value={PAID_ADS_VERSION} />
        <PublicCard>
          <h1 className="text-[22px] font-bold leading-tight">{UI.title[lang]}</h1>
          <p className="mt-3 text-[15px] leading-snug text-ink-2">{text}</p>
        </PublicCard>
        <PublicCard>
          <label className="block text-[15px] font-semibold" htmlFor="signed-name">{UI.name[lang]}</label>
          <input id="signed-name" name="name" required minLength={2} maxLength={120} autoComplete="name" defaultValue={contact?.name ?? ""} className="input mt-1 w-full text-[16px]" />
          <label className="mt-4 flex cursor-pointer items-start gap-3 text-[15px] leading-snug">
            <input type="checkbox" name="guardian" className="mt-0.5 h-6 w-6 shrink-0 accent-[rgb(var(--accent))]" /><span>{UI.guardian[lang]}</span>
          </label>
          <label className="mt-3 flex cursor-pointer items-start gap-3 text-[15px] leading-snug">
            <input type="checkbox" name="agree" required className="mt-0.5 h-6 w-6 shrink-0 accent-[rgb(var(--accent))]" /><span>{UI.agree[lang]}</span>
          </label>
        </PublicCard>
        <PublicButton business={business} type="submit">{UI.submit[lang]}</PublicButton>
      </form>
    </PublicShell>
  );
}
