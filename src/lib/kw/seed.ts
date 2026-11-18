/**
 * Starter semantic core as DATA (MARKETING-PLAN D.1, source: `docs/council/mkt/07-riga-market.md` §2.1–2.2). Not a schema, not a
 * migration: `loadStarterCore()` (store.ts) writes it into `kw_keywords` on the owner's button, idempotently. The wording is the
 * file's: «a / b» means two phrases. Volumes are NOT here: they come only from Keyword Planner (07 marks all of them «Проверить»).
 * Negative lists are the file's «стартовый список, предположение [О]» and stay «предложено» until the owner puts them into the account.
 */
import type { Business } from "../db/schema";
import type { KwIntent, KwLang } from "../db/schema/kw";

type Row = [cluster: string, lv: string, ru: string, en: string];
export type SeedKeyword = { business: Business; lang: KwLang; text: string; cluster: string; intent: KwIntent };

const POLAR_HOT: Row[] = [
  ["Купель", "ledus vanna Rīga", "ледяная купель Рига", "cold plunge Riga"],
  ["Купель", "ledus vanna pierīga / ledus vanna Piņķi / ledus vanna Mārupe", "купель Пиньки / купель Марупе", "ice bath Riga"],
  ["Купель", "aukstā vanna rezervācija", "холодная купель запись", "cold plunge near Riga"],
  ["Сауна и купель", "pirts un ledus vanna", "сауна с купелью Рига", "sauna and cold plunge Riga"],
  ["Сауна и купель", "pirts Rīga rezervēt", "сауна Рига забронировать", "book sauna Riga"],
  ["Сауна и купель", "sauna klubs Rīga", "сауна клуб Рига", "sauna club Riga"],
  ["Сауна и купель", "pirts ar aukstā ūdens vannu", "русская баня с купелью Рига", "contrast therapy Riga"],
  ["Дыхание", "elpošanas nodarbība Rīga", "дыхательные практики Рига запись", "breathwork Riga"],
  ["Дыхание", "Wim Hof nodarbība Rīga", "метод Вима Хофа Рига", "Wim Hof Riga"],
  ["Клуб", "atjaunošanās klubs Rīga", "клуб восстановления Рига", "recovery club Riga"],
  ["Абонемент и группы", "pirts abonements / pirts sezonas karte", "абонемент сауна Рига", "sauna membership Riga"],
  ["Абонемент и группы", "pirts grupai / korporatīvais pasākums pirtī", "сауна для компании Рига", "corporate sauna Riga"],
];
const POLAR_WARM: Row[] = [
  ["Холодная вода", "aukstā ūdens terapija", "закаливание холодной водой", "cold water therapy"],
  ["Контрастная терапия", "kontrastterapija pirts + aukstums", "контрастные процедуры сауна + холод", "contrast therapy sauna"],
  ["Восстановление", "atpūta pēc treniņa", "восстановление после тренировки", "post workout recovery sauna"],
  ["Ритуал", "pirts ritms / pirts rituāls", "банный ритуал", "sauna ritual"],
  ["Дыхание", "vingrojumi + elpošana + aukstums", "дыхание + холод + сауна", "breathwork cold plunge sauna"],
  ["Подарки", "dāvanu karte pirts", "подарочный сертификат сауна / подарочный сертификат баня", "sauna gift card Riga"],
  ["Подарки", "pirts pāriem / pirts dzimšanas dienai", "сауна на день рождения / сауна для двоих", "sauna date idea Riga"],
  ["Стресс", "stresa mazināšana aukstumā", "как снять стресс баня холод", "stress relief cold plunge"],
  ["За городом", "izbraukt no pilsētas atpūsties", "куда поехать отдохнуть за Ригой", "wellness near Riga"],
];
const POLAR_INFO: Row[] = [
  ["Польза и риски", "ledus vannas ieguvumi / ledus vannas kaitējums", "польза ледяных ванн / противопоказания ледяной ванны", "ice bath benefits / ice bath risks"],
  ["Как делать", "cik ilgi sēdēt ledus vannā", "сколько сидеть в ледяной ванне", "how long ice bath"],
  ["Как делать", "aukstā duša vai ledus vanna", "холодный душ или купель", "cold shower vs ice bath"],
  ["Как делать", "kā sākt ar aukstumu", "как начать закаляться", "how to start cold plunging"],
  ["Как делать", "Wim Hof elpošana kā", "дыхание по Вим Хофу как делать", "Wim Hof breathing guide"],
  ["Как делать", "pirts noteikumi / kā iet pirtī", "как ходить в баню правильно", "sauna etiquette"],
];
const HS_HOT: Row[] = [
  ["Пошив штор", "aizkaru šūšana pēc pasūtījuma Rīga", "пошив штор на заказ Рига", "custom curtains Riga"],
  ["Пошив штор", "aizkari pēc mēra", "шторы по размеру Рига", "made to measure curtains Riga"],
  ["Салон", "aizkaru salons Rīga", "салон штор Рига", "curtain shop Riga"],
  ["Монтаж и замер", "aizkaru uzstādīšana / aizkaru montāža", "монтаж штор Рига", "curtain installation Riga"],
  ["Монтаж и замер", "mērīšana aizkariem", "замер штор на дому", "curtain measuring service Riga"],
  ["Пошив штор", "portjeras, tilla, aizkari dzīvoklim", "портьеры и тюль заказать", "blackout curtains made to order"],
  ["Пошив штор", "aizkari guļamistabai / aizkari viesistabai", "шторы в спальню на заказ / шторы в гостиную на заказ", "bedroom curtains Riga"],
  ["Монтаж и замер", "aizkaru karnīzes uzstādīšana", "карнизы установка Рига", "curtain rails installation"],
  ["Химчистка", "aizkaru ķīmiskā tīrīšana Rīga", "химчистка штор Рига", "curtain dry cleaning Riga"],
  ["Химчистка", "aizkaru tīrīšana ar izbraukšanu", "чистка штор с выездом / снятие и навеска штор", "curtain cleaning pickup Riga"],
  ["Химчистка", "paklāju tīrīšana + aizkari", "химчистка ковров и штор", "rug and curtain cleaning"],
  ["Жалюзи и рулонные", "žalūzijas Rīga pēc pasūtījuma", "жалюзи Рига на заказ", "blinds Riga"],
  ["Жалюзи и рулонные", "rullo aizkari / dienas-nakts aizkari", "рулонные шторы Рига / шторы день-ночь Рига", "roller blinds Riga"],
];
const HS_WARM: Row[] = [
  ["Ткани", "aizkaru audumi katalogs", "ткани для штор каталог", "curtain fabrics"],
  ["Цена", "aizkaru cena par kvadrātmetru", "сколько стоит пошив штор", "curtain sewing price"],
  ["Дизайн", "aizkaru dizains 2026", "дизайн штор 2026 / тренды штор", "curtain trends"],
  ["Дизайн", "aizkari + interjers dizainers", "шторы + дизайнер интерьера", "interior designer curtains"],
  ["Пошив штор", "pilnīgs aptumšojums aizkari", "блэкаут шторы заказать", "blackout curtains"],
  ["Новостройка", "aizkari jaunbūvei / aizkari jaunajam dzīvoklim", "шторы в новостройку", "curtains new apartment Riga"],
  ["Пошив штор", "aizkari mājai ar augstiem logiem", "шторы на панорамные окна", "curtains for large windows"],
  ["Уход", "aizkaru kopšana / aizkaru mazgāšana", "как стирать шторы / сдать шторы в химчистку", "how to clean curtains"],
  ["Текстиль", "mājas tekstils pasūtījums", "домашний текстиль на заказ", "home textile custom"],
];
const HS_INFO: Row[] = [
  ["Замер", "kā izmērīt aizkarus", "как правильно сделать замер штор", "how to measure for curtains"],
  ["Ткани", "kādu audumu izvēlēties aizkariem", "какую ткань выбрать для штор", "best fabric for curtains"],
  ["Уход", "kā mazgāt aizkarus", "как постирать шторы", "how to wash curtains"],
  ["Размеры", "aizkaru augstums / aizkaru platums", "на какой ширине и высоте вешать шторы", "curtain length guide"],
];

/** Competitors' brands: «Допустим bid, но не использовать чужой бренд в тексте объявления» (07). Low priority, idea status only. */
const POLAR_BRAND: { lang: KwLang; text: string }[] = [
  { lang: "lv", text: "miers sauna" }, { lang: "lv", text: "miers pirts" }, { lang: "lv", text: "miers.lv" }, { lang: "lv", text: "myfitness recovery" }, { lang: "lv", text: "kempinski spa pirts" },
];
const HS_BRAND: { lang: KwLang; text: string }[] = [
  { lang: "lv", text: "lite" }, { lang: "lv", text: "lite.lv" }, { lang: "lv", text: "IKEA aizkari" }, { lang: "lv", text: "tapetenshop" }, { lang: "lv", text: "paklāju ekspresis" },
];

const split = (s: string) => s.split(" / ").map((x) => x.trim()).filter(Boolean);
function expand(business: Business, rows: Row[], intent: KwIntent): SeedKeyword[] {
  const out: SeedKeyword[] = [];
  for (const [cluster, lv, ru, en] of rows) for (const [lang, cell] of [["lv", lv], ["ru", ru], ["en", en]] as const) for (const text of split(cell)) out.push({ business, lang, text, cluster, intent });
  return out;
}

export const STARTER_CORE: SeedKeyword[] = [
  ...expand("polar", POLAR_HOT, "hot"), ...expand("polar", POLAR_WARM, "warm"), ...expand("polar", POLAR_INFO, "info"),
  ...POLAR_BRAND.map((b): SeedKeyword => ({ business: "polar", ...b, cluster: "Бренды конкурентов", intent: "competitor_brand" })),
  ...expand("homestory", HS_HOT, "hot"), ...expand("homestory", HS_WARM, "warm"), ...expand("homestory", HS_INFO, "info"),
  ...HS_BRAND.map((b): SeedKeyword => ({ business: "homestory", ...b, cluster: "Бренды конкурентов", intent: "competitor_brand" })),
];

export type SeedNegativeList = { business: Business; name: string; lang: KwLang | "all"; kind: "start" | "medical"; items: string[] };
const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);
export const STARTER_NEGATIVES: SeedNegativeList[] = [
  { business: "polar", name: "Polar · минус-слова LV", lang: "lv", kind: "start", items: list("pirkt, cena veikals, bērniem, bērnu, vanna mājām, piepūšama, baseins, iegādāties, darbs, vakance, bezmaksas, receptes, ledus hokejs, slidotava, ledus kafija") },
  { business: "polar", name: "Polar · минус-слова RU", lang: "ru", kind: "start", items: list("купить, цена магазин, надувная, бассейн, работа, вакансия, скачать, бесплатно, реферат, фильм, хоккей, каток, лёд для напитков, ванна для дома") },
  { business: "polar", name: "Polar · минус-слова EN", lang: "en", kind: "start", items: list("buy, shop, inflatable, diy, jobs, free, pdf, hockey, tub price, amazon, tutorial video, bestway cold plunge, aio ice bath") },
  { business: "polar", name: "Polar · медицинские запросы", lang: "all", kind: "medical", items: list("ārsts, slimnīca, onkoloģija, depresija ārstēšana") },
  { business: "homestory", name: "HomeStory · минус-слова LV", lang: "lv", kind: "start", items: list("bezmaksas, DIY, darīt pašam, šujmašīna, šūšanas kursi, vakance, darbs, lietoti, tapetes, dušas aizkars, vannas istabas aizkars, teātra aizkars, mašīnu salons") },
  { business: "homestory", name: "HomeStory · минус-слова RU", lang: "ru", kind: "start", items: list("своими руками, выкройка, швейная машина, курсы, работа, вакансия, бесплатно, б/у, обои, театральный занавес, купить готовые, aliexpress") },
  { business: "homestory", name: "HomeStory · минус-слова EN", lang: "en", kind: "start", items: list("diy, pattern, sewing machine, jobs, free, used, wallpaper, shower curtain, theatre curtain, amazon") },
];
