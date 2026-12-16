/**
 * Common words of an estimate typed in one language and printed in another (the PDF language): rooms, product types, the
 * sheet's prepayment rows. «Спальня» in a Latvian PDF → «Guļamistaba», «Virtuve» in a Russian one → «Кухня». A name that is
 * not in the list, or is already in the PDF language, stays exactly as typed.
 */
import type { EstimateLang } from "./types";

type Entry = { lv: string; ru: string; en: string; alias?: string[] };
const ENTRIES: Entry[] = [
  // rooms
  { lv: "Guļamistaba", ru: "Спальня", en: "Bedroom", alias: ["спальная", "спальная комната", "gulamistaba"] },
  { lv: "Virtuve", ru: "Кухня", en: "Kitchen" },
  { lv: "Viesistaba", ru: "Гостиная", en: "Living room", alias: ["зал", "dzīvojamā istaba", "dzivojama istaba", "salons", "living"] },
  { lv: "Bērnistaba", ru: "Детская", en: "Children's room", alias: ["bērnu istaba", "bernu istaba", "детская комната", "nursery", "kids room"] },
  { lv: "Kabinets", ru: "Кабинет", en: "Study", alias: ["office", "darba kabinets"] },
  { lv: "Vannas istaba", ru: "Ванная", en: "Bathroom", alias: ["ванная комната", "vannasistaba"] },
  { lv: "Priekšnams", ru: "Прихожая", en: "Hallway", alias: ["gaitenis", "коридор", "hall", "corridor"] },
  { lv: "Ēdamistaba", ru: "Столовая", en: "Dining room", alias: ["edamistaba"] },
  { lv: "Terase", ru: "Терраса", en: "Terrace" },
  { lv: "Balkons", ru: "Балкон", en: "Balcony" },
  // product types (Izstrādājuma veids)
  { lv: "Aizkari", ru: "Шторы", en: "Curtains", alias: ["портьеры"] },
  { lv: "Žalūzijas", ru: "Жалюзи", en: "Blinds" },
  { lv: "Romiešu aizkari", ru: "Римские шторы", en: "Roman blinds", alias: ["romiešu žalūzijas", "римские"] },
  { lv: "Rullo žalūzijas", ru: "Рулонные шторы", en: "Roller blinds", alias: ["рулонные жалюзи"] },
  { lv: "Tills", ru: "Тюль", en: "Tulle" },
  { lv: "Karnīzes", ru: "Карнизы", en: "Curtain rails" },
  // «Papildus pakalpojumi» line names the smart fill writes (the «Veids» next to them is a code and stays)
  { lv: "Sliedes", ru: "Рельсы", en: "Rails" },
  { lv: "Sliede", ru: "Рельс", en: "Rail" },
  { lv: "Kronšteini", ru: "Кронштейны", en: "Brackets" },
  { lv: "Paceļamā sistēma", ru: "Подъёмный механизм", en: "Lifting mechanism" },
  { lv: "Odere", ru: "Подкладка", en: "Lining" },
  { lv: "Aukla", ru: "Шнур", en: "Cord" },
  { lv: "Liekums", ru: "Изгиб", en: "Bend" },
  { lv: "Savienojums", ru: "Соединитель", en: "Connector" },
  { lv: "Audums", ru: "Ткань", en: "Fabric" },
  { lv: "Darbs", ru: "Работа", en: "Work" },
  { lv: "Lenta", ru: "Лента", en: "Tape", alias: ["lente", "шторная лента"] },
  { lv: "Furnitūra", ru: "Фурнитура", en: "Hardware" },
  // rows the smart fill and «+ строка» write, and their «Veids» words (audit 16.12: Latvian in a RU / EN PDF, Russian in a LV one)
  { lv: "Dekoratīvā lente", ru: "Декоративная лента", en: "Decorative trim", alias: ["dekoratīvā lenta", "декоративная тесьма", "тесьма"] },
  { lv: "Audums (apakša)", ru: "Ткань (низ)", en: "Fabric (bottom)", alias: ["ткань низа"] },
  { lv: "šūšana", ru: "пошив", en: "sewing", alias: ["шитьё", "шитье"] },
  { lv: "šūšana ar oderi", ru: "пошив с подкладкой", en: "sewing with lining", alias: ["пошив на подкладке"] },
  { lv: "Rom.žal.šūšana", ru: "пошив римской шторы", en: "Roman blind sewing" },
  { lv: "dubultā Rom.ž.š.", ru: "пошив римской шторы с подкладкой", en: "lined Roman blind sewing" },
  { lv: "ar slīdposmiem", ru: "с бегунками", en: "with runners" },
  { lv: "Atsēji", ru: "Подхваты", en: "Tiebacks", alias: ["atsējs", "подхват"] },
  { lv: "Āķi sienas", ru: "Настенные крючки", en: "Wall hooks", alias: ["āķis sienas", "крючки настенные", "крючки на стену", "настенный крючок"] },
  { lv: "Kistes", ru: "Кисти", en: "Tassels", alias: ["kiste", "кисть"] },
  { lv: "Bārkstis", ru: "Бахрома", en: "Fringe" },
  { lv: "Kronšteins", ru: "Кронштейн", en: "Bracket" },
  { lv: "Karnīze", ru: "Карниз", en: "Curtain rail" },
  { lv: "Montāža", ru: "Монтаж", en: "Installation" },
  { lv: "Demontāža", ru: "Демонтаж", en: "Removal" },
  { lv: "Piegāde", ru: "Доставка", en: "Delivery" },
  { lv: "Transports", ru: "Транспорт", en: "Transport" },
  { lv: "Uzmērīšana", ru: "Замер", en: "Measuring", alias: ["mērīšana", "замеры"] },
  { lv: "Dizainera izbraukums", ru: "Выезд дизайнера", en: "Designer visit" },
  { lv: "Izbraukums", ru: "Выезд", en: "Call-out" },
  // colours of rails and hardware («KS, balts»)
  { lv: "balts", ru: "белый", en: "white" },
  { lv: "melns", ru: "чёрный", en: "black" },
  { lv: "pelēks", ru: "серый", en: "grey" },
  { lv: "bēšs", ru: "бежевый", en: "beige" },
  { lv: "brūns", ru: "коричневый", en: "brown" },
  // prepayment rows of the sheet
  { lv: "Priekšapmaksa", ru: "Предоплата", en: "Prepayment" },
  { lv: "Kārtējais maksājums", ru: "Очередной платёж", en: "Interim payment" },
  { lv: "Norēķinu datums", ru: "Окончательный расчёт", en: "Final settlement" },
];

const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ").trim();
const INDEX = new Map<string, Entry>();
for (const e of ENTRIES) for (const n of [e.lv, e.ru, e.en, ...(e.alias ?? [])]) INDEX.set(norm(n), e);

/** One word / phrase in the PDF language; unknown → as typed (an already right word keeps its spelling). */
export function wordIn(s: string, lang: EstimateLang): string {
  const t = s.trim();
  if (!t) return s;
  const e = INDEX.get(norm(t));
  if (!e) return s;
  return norm(e[lang]) === norm(t) ? t : e[lang];
}
/** A comma list («Aizkari, žalūzijas») word by word. */
export function wordsIn(s: string, lang: EstimateLang): string {
  return s.split(/\s*,\s*/).map((x) => wordIn(x, lang)).filter(Boolean).join(", ");
}
