/**
 * Texts of the photo consents (11-legal §1.5): DRAFTS for the lawyer (question Q-L4), versioned. Pure (safe for client components).
 * The version string is stored with every consent (`material_consents.policy_version`, `consent_records.text_version`): changing a
 * text means a NEW version, never an edit of the old one. LV/EN are working translations: the lawyer / a native speaker checks them.
 */
export type ConsentLang = "ru" | "lv" | "en";

/** The sign at the entrance / in the announcement (Art. 13 GDPR, DVI recommendation) — the basis text of the owner's quick mark. */
export const SIGN_VERSION = "sign:v1";
export const SIGN_TEXT: Record<ConsentLang, string> = {
  ru: "Во время занятия ведётся фото- и видеосъёмка для соцсетей клуба. Если не хотите попасть в кадр, скажите фотографу или выберите зону без съёмки.",
  lv: "Nodarbības laikā notiek foto un video filmēšana klubam sociālajiem tīkliem. Ja nevēlaties nokļūt kadrā, pasakiet fotogrāfam vai izvēlieties zonu bez filmēšanas.",
  en: "Photos and videos are taken during the session for the club's social media. If you do not want to be in the frame, tell the photographer or choose a no-filming zone.",
};

/** A person's own consent for PAID advertising (the checkbox on the personal link). Not pre-ticked, not required for anything else. */
export const PAID_ADS_VERSION = "paid-ads:v1";
export const PAID_ADS_TEXT: Record<ConsentLang, string> = {
  ru: "Я согласен(на), чтобы фото/видео с моим участием использовались в платной рекламе (Instagram, Facebook, Google). Рекламные объявления могут оставаться в публичных архивах рекламы платформ (например, Meta Ad Library) до 1 года после показа, даже если я отзову согласие. Согласие добровольное, не влияет на запись и может быть отозвано в любой момент по этой ссылке; ранее опубликованные материалы будут удалены или сняты в течение 3 рабочих дней.",
  lv: "Piekrītu, ka foto/video ar manu piedalīšanos tiek izmantoti apmaksātā reklāmā (Instagram, Facebook, Google). Reklāmas var palikt platformu publiskajos reklāmu arhīvos (piemēram, Meta Ad Library) līdz 1 gadam pēc parādīšanas, pat ja atsaukšu piekrišanu. Piekrišana ir brīvprātīga, neietekmē pieteikšanos un jebkurā laikā atsaucama pa šo saiti; iepriekš publicētie materiāli tiks noņemti 3 darba dienu laikā.",
  en: "I agree that photos/videos with my participation may be used in paid advertising (Instagram, Facebook, Google). Ads may remain in the platforms' public ad archives (for example Meta Ad Library) for up to 1 year after they ran, even if I withdraw my consent. The consent is voluntary, does not affect my booking and can be withdrawn at any time through this link; materials already published will be taken down within 3 working days.",
};

/** Consent is valid for 24 months, then it is renewed (11 §1.4 p.7). */
export const CONSENT_MONTHS = 24;
export const RENEWAL_NOTICE_DAYS = 30;
/** Revocation is carried out within 3 WORKING days (11 §1.4 p.6). */
export const REVOKE_SLA_WORKDAYS = 3;
