/**
 * Data classes for the AI gateway (privacy-security.md §2.4, SPEC §9.2):
 * C0 public · C1 business · C2 personal (only masked) · C3 special (health, questionnaire, photos of people — never)
 * · C4 secrets (never).
 *
 * `AI_FIELD_CLASS` labels the fields agents may read; a field not in the map counts as C2 (masked), a C3/C4 field
 * name anywhere in a context refuses the run. The app-wide `FIELD_CLASS` dictionary (privacy R12) may later replace it.
 */
export type DataClass = "C0" | "C1" | "C2" | "C3" | "C4";

export const AI_FIELD_CLASS: Record<string, DataClass> = {
  // C0/C1
  "brand.name": "C0", "brand.tone": "C0", "price_item.name": "C0", "price_item.price": "C0", "post.caption": "C0",
  "metric.value": "C1", "digest.facts": "C1", "digest.lines": "C1", "lab_item.title": "C1", "lab_item.hypothesis": "C1",
  "order.kind": "C1", "order.stage": "C1", "booking.start_at": "C1", "deal.stage": "C1",
  // C2
  "contact.first_name": "C2", "contact.name": "C2", "contact.phone": "C2", "contact.email": "C2", "contact.address": "C2",
  "message.text": "C2", "order.address": "C2",
  // C3
  "contact.health": "C3", "questionnaire": "C3", "contraindications": "C3", "health": "C3", "anketa": "C3",
  // wave 4C: the questionnaire table and its derived fields (badge, flagged items, review note, health consent)
  "waiver": "C3", "waivers": "C3", "flagged_items": "C3", "flaggedItems": "C3", "health_badge": "C3", "healthBadge": "C3", "review_note": "C3",
  // 0029 (Altegio import): the Altegio card of a Polar client and the comments of clients and records (may hold health answers)
  "polar_client_cards": "C3", "polarClientCards": "C3", "polarClientCard": "C3", "altegio_comment": "C3", "altegioComment": "C3", "altegio_raw": "C3", "altegioRaw": "C3",
  // C4
  "token": "C4", "api_key": "C4", "password": "C4", "secret": "C4",
};

/** Object keys that must never reach a model (C3/C4), matched case-insensitively on the key name. */
const FORBIDDEN_KEY = /^(health|health_?data|healthNote|health_?badge|health_?details|questionnaire|anketa|anketas?|waivers?|waiver_?\w*|flagged_?items|review_?note(_?enc)?|contraindications?|medical|diagnos[ie]s|polar_?client_?cards?|altegio_?comment|altegio_?raw|pregnan(cy|t)|password(_?hash)?|passwordHash|api_?key|apiKey|secret|token|access_?token|accessToken|key_?cipher|keyCipher|cipher|account_?enc|accountEnc|account_?kid|sensitive_?values?|sensitiveValues|personal_?code|personalCode|passport)$/i;

/**
 * Health / special-category words (RU, LV, EN). Deliberately broad: a false positive sends the step to a human,
 * a false negative would send health data to a model.
 */
const SPECIAL_WORDS = [
  // ru
  "противопоказан", "беременн", "давлени[ея]", "гипертон", "сердц", "инфаркт", "инсульт", "диабет", "эпилеп", "астм", "онколог",
  "диагноз", "болезн", "заболеван", "лекарств", "таблетк", "операци[яи]", "травм", "аллерги", "кардиостимул", "варикоз", "тромб",
  "анкет[аеуы] здоровья", "справк[аеу] (от|о) врач",
  // lv
  "grūtniec", "spiedien", "sirds", "diabēt", "epilepsij", "astm", "slimīb", "diagnoz", "zāles", "operācij", "trauma", "alerģij", "kontrindikācij",
  // en
  "pregnan", "blood pressure", "hypertension", "heart (condition|disease|attack)", "diabet", "epilep", "asthma", "diagnos", "contraindicat",
  "medication", "surgery", "allerg", "pacemaker",
  // wave 2 (S9): back, spine and joints (the clients of Polar write about these), RU / LV / EN, also in Latin letters
  "спин(а|ы|у|е|ой|ою)(?![а-яё])", "позвоночник", "позвонк", "грыж[аиу]", "протрузи", "остеохондроз", "сколиоз", "артрит", "артроз", "мигрен", "сустав", "невралги", "онкологи", "химиотерап",
  "mugurkaul", "mugur[aās]", "mugura sāp", "išiass", "hernij", "skolioz", "artrīt", "artroz", "migrēn", "locītav", "onkoloģ",
  "back pain", "\\bspine\\b", "spinal", "herniat", "scolios", "arthritis", "arthrosis", "migraine", "joint pain", "cancer", "chemotherap",
  "bolit spina", "pozvonochnik", "gryzh", "spina bolit", "sustav",
  // wave 4C: purpose of the health consent in `consent_records` and the questionnaire's own names
  "health_data", "waiver:v", "needs_review",
];
const SPECIAL_RE = new RegExp(SPECIAL_WORDS.join("|"), "i");

export function textHasSpecialCategory(text: string): boolean {
  return SPECIAL_RE.test(text);
}

/** Значение своего поля из переноса с пометкой `sensitive` (src/lib/db/schema/migration.ts, CustomValue). */
const isSensitiveEntry = (v: unknown) => !!v && typeof v === "object" && !Array.isArray(v) && ((v as { sensitive?: unknown }).sensitive === true || (v as { $sensitive?: unknown }).$sensitive === true);

export type ClassScan = { forbiddenKeys: string[]; specialText: boolean };

/** Walk any JSON-ish value: forbidden keys (C3/C4) and special-category words in strings. */
export function scanForForbidden(value: unknown, path = ""): ClassScan {
  const out: ClassScan = { forbiddenKeys: [], specialText: false };
  const walk = (v: unknown, p: string) => {
    if (typeof v === "string") { if (!out.specialText && SPECIAL_RE.test(v)) out.specialText = true; return; }
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${p}[${i}]`)); return; }
    if (v && typeof v === "object" && !(v instanceof Date) && !Buffer.isBuffer(v)) {
      for (const [k, x] of Object.entries(v)) {
        const kp = p ? `${p}.${k}` : k;
        // 0028: своё поле, помеченное чувствительным (персональный код, паспорт, счёт), — как C4, даже без значения
        if (FORBIDDEN_KEY.test(k) || AI_FIELD_CLASS[k] === "C3" || AI_FIELD_CLASS[k] === "C4" || isSensitiveEntry(x)) out.forbiddenKeys.push(kp);
        else walk(x, kp);
      }
    }
  };
  walk(value, path);
  return out;
}
