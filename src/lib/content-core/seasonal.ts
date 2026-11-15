import type { StylePresetId } from './carousel-style-presets';

type Loc = { ru: string; lv: string; en: string };
type Occasion = { id: string; date: (year: number) => Date; name: Loc; preset: Exclude<StylePresetId, 'auto'>; starter: Loc };

// All dates are calendar days (UTC midnight) so they never shift with the viewer's time zone.
const day = (year: number, month: number, d: number) => new Date(Date.UTC(year, month - 1, d));
/** Nth weekday (0 = Sunday) of a month. */
const nthWeekday = (year: number, month: number, weekday: number, n: number) => { const first = day(year, month, 1); return day(year, month, 1 + ((weekday - first.getUTCDay() + 7) % 7) + 7 * (n - 1)); };
const lastSunday = (year: number, month: number) => { const last = day(year, month + 1, 0); return day(year, month, last.getUTCDate() - last.getUTCDay()); };
/** Western Easter Sunday (anonymous Gregorian algorithm). */
export function easter(year: number) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), dayOfMonth = ((h + l - 7 * m + 114) % 31) + 1;
  return day(year, month, dayOfMonth);
}
const blackFriday = (year: number) => { const thanksgiving = nthWeekday(year, 11, 4, 4); return day(year, 11, thanksgiving.getUTCDate() + 1); };

// Offer terms, prices and dates are never invented: every starter asks the author to supply them.
export const OCCASIONS: Occasion[] = [
  { id: 'new-year', date: y => day(y, 1, 1), name: { ru: 'Новый год', lv: 'Jaunais gads', en: 'New Year' }, preset: 'brand', starter: { ru: 'Новогодняя карусель-настроение: тёплая атмосфера, пожелание, адрес магазина в конце. Идея: ', lv: 'Jaungada noskaņas karuselis: silta atmosfēra, vēlējums, veikala adrese beigās. Ideja: ', en: 'A New Year mood carousel: warm atmosphere, a wish, the store address at the end. Idea: ' } },
  { id: 'valentine', date: y => day(y, 2, 14), name: { ru: 'День святого Валентина', lv: 'Valentīndiena', en: "Valentine's Day" }, preset: 'inspiration', starter: { ru: 'Подборка идей ко Дню святого Валентина: по одной идее на слайд. Тема: ', lv: 'Ideju izlase Valentīndienai: viena ideja uz slaidu. Tēma: ', en: "A collection of Valentine's Day ideas: one idea per slide. Topic: " } },
  { id: 'womens-day', date: y => day(y, 3, 8), name: { ru: '8 марта', lv: 'Sieviešu diena (8. marts)', en: "International Women's Day" }, preset: 'inspiration', starter: { ru: 'Карусель к 8 марта: идеи и тёплое поздравление. Тема: ', lv: 'Karuselis 8. martam: idejas un sirsnīgs apsveikums. Tēma: ', en: "A carousel for 8 March: ideas and a warm greeting. Topic: " } },
  { id: 'clocks-spring', date: y => lastSunday(y, 3), name: { ru: 'Переход на летнее время', lv: 'Pāreja uz vasaras laiku', en: 'Clocks go forward' }, preset: 'education', starter: { ru: 'Карусель-советы к началу весны и длинных вечеров: как обновить дом. Тема: ', lv: 'Padomu karuselis pavasara sākumam: kā atjaunot mājokli. Tēma: ', en: 'A tips carousel for the start of spring: how to refresh the home. Topic: ' } },
  { id: 'easter', date: easter, name: { ru: 'Пасха (Lieldienas)', lv: 'Lieldienas', en: 'Easter' }, preset: 'brand', starter: { ru: 'Пасхальная карусель-настроение: уют и свет в доме, поздравление. Идея: ', lv: 'Lieldienu noskaņas karuselis: mājīgums un gaisma mājās, apsveikums. Ideja: ', en: 'An Easter mood carousel: a cosy, bright home, a greeting. Idea: ' } },
  { id: 'mothers-day', date: y => nthWeekday(y, 5, 0, 2), name: { ru: 'День матери', lv: 'Mātes diena', en: "Mother's Day" }, preset: 'inspiration', starter: { ru: 'Подборка идей ко Дню матери: подарки и уют для дома. Тема: ', lv: 'Ideju izlase Mātes dienai: dāvanas un mājīgums. Tēma: ', en: "A collection of Mother's Day ideas: gifts and a cosy home. Topic: " } },
  { id: 'jani', date: y => day(y, 6, 23), name: { ru: 'Лиго и Янов день', lv: 'Līgo un Jāņi', en: 'Midsummer (Jāņi)' }, preset: 'brand', starter: { ru: 'Карусель к Лиго и Яновым дням: лето, природа, загородный дом и двор. Идея: ', lv: 'Karuselis Līgo un Jāņiem: vasara, daba, lauku mājas un pagalms. Ideja: ', en: 'A Midsummer carousel: summer, nature, the country house and yard. Idea: ' } },
  { id: 'knowledge-day', date: y => day(y, 9, 1), name: { ru: '1 сентября (День знаний)', lv: 'Zinību diena', en: 'Back to school (1 Sept)' }, preset: 'education', starter: { ru: 'Карусель к 1 сентября: как подготовить рабочее место и свет для учёбы. Тема: ', lv: 'Karuselis 1. septembrim: kā sagatavot darba vietu un apgaismojumu mācībām. Tēma: ', en: 'A back-to-school carousel: how to set up a study space and lighting. Topic: ' } },
  { id: 'fathers-day', date: y => nthWeekday(y, 9, 0, 2), name: { ru: 'День отца', lv: 'Tēvadiena', en: "Father's Day" }, preset: 'inspiration', starter: { ru: 'Подборка идей ко Дню отца: подарки и проекты для дома. Тема: ', lv: 'Ideju izlase Tēvadienai: dāvanas un mājas projekti. Tēma: ', en: "A collection of Father's Day ideas: gifts and home projects. Topic: " } },
  { id: 'clocks-autumn', date: y => lastSunday(y, 10), name: { ru: 'Переход на зимнее время', lv: 'Pāreja uz ziemas laiku', en: 'Clocks go back' }, preset: 'education', starter: { ru: 'Карусель-советы к тёмным вечерам: как сделать дом светлее и уютнее. Тема: ', lv: 'Padomu karuselis tumšajiem vakariem: kā mājokli padarīt gaišāku un mājīgāku. Tēma: ', en: 'A tips carousel for darker evenings: how to make the home brighter and cosier. Topic: ' } },
  { id: 'independence', date: y => day(y, 11, 18), name: { ru: 'День провозглашения Латвии (18 ноября)', lv: 'Latvijas proklamēšanas diena', en: 'Latvia Independence Day (18 Nov)' }, preset: 'brand', starter: { ru: 'Праздничная карусель ко Дню провозглашения Латвии: гордость, дом, наша история. Идея: ', lv: 'Svētku karuselis Latvijas proklamēšanas dienai: lepnums, mājas, mūsu stāsts. Ideja: ', en: "A festive carousel for Latvia's Independence Day: pride, home, our story. Idea: " } },
  { id: 'black-friday', date: blackFriday, name: { ru: 'Чёрная пятница', lv: 'Melnā piektdiena', en: 'Black Friday' }, preset: 'news', starter: { ru: 'Анонс к Чёрной пятнице: условия, скидки и сроки только из этого текста. Что предлагаем: ', lv: 'Melnās piektdienas paziņojums: nosacījumi, atlaides un termiņi tikai no šī teksta. Ko piedāvājam: ', en: 'A Black Friday announcement: terms, discounts and dates only from this text. What we offer: ' } },
  { id: 'cyber-monday', date: y => day(y, 11, blackFriday(y).getUTCDate() + 3), name: { ru: 'Киберпонедельник', lv: 'Kiberpirmdiena', en: 'Cyber Monday' }, preset: 'news', starter: { ru: 'Анонс к Киберпонедельнику: условия и сроки только из этого текста. Что предлагаем: ', lv: 'Kiberpirmdienas paziņojums: nosacījumi un termiņi tikai no šī teksta. Ko piedāvājam: ', en: 'A Cyber Monday announcement: terms and dates only from this text. What we offer: ' } },
  { id: 'solstice', date: y => day(y, 12, 21), name: { ru: 'Зимнее солнцестояние', lv: 'Ziemas saulgrieži', en: 'Winter solstice' }, preset: 'education', starter: { ru: 'Карусель-советы к самой длинной ночи: как добавить света и тепла в дом. Тема: ', lv: 'Padomu karuselis garākajai naktij: kā mājās pievienot gaismu un siltumu. Tēma: ', en: 'A tips carousel for the longest night: how to bring light and warmth home. Topic: ' } },
  { id: 'christmas', date: y => day(y, 12, 24), name: { ru: 'Рождество (Ziemassvētki)', lv: 'Ziemassvētki', en: 'Christmas' }, preset: 'inspiration', starter: { ru: 'Подборка идей к Рождеству: праздничный свет и украшение дома. Тема: ', lv: 'Ideju izlase Ziemassvētkiem: svētku gaisma un mājokļa rotāšana. Tēma: ', en: 'A collection of Christmas ideas: festive lighting and home decoration. Topic: ' } },
  { id: 'new-year-eve', date: y => day(y, 12, 31), name: { ru: 'Новогодняя ночь', lv: 'Vecgada vakars', en: "New Year's Eve" }, preset: 'brand', starter: { ru: 'Карусель-настроение к новогодней ночи: праздничная атмосфера и пожелание. Идея: ', lv: 'Vecgada vakara noskaņas karuselis: svētku atmosfēra un vēlējums. Ideja: ', en: "A New Year's Eve mood carousel: festive atmosphere and a wish. Idea: " } },
];

export type UpcomingOccasion = { id: string; date: Date; daysLeft: number; name: Loc; preset: Occasion['preset']; starter: Loc; prepare: boolean };
/** Occasions within `horizonDays` of `today` (a UTC-midnight calendar day), nearest first. `prepare` flags the last three weeks. */
export function upcomingOccasions(today: Date, horizonDays = 60, limit = 6): UpcomingOccasion[] {
  const year = today.getUTCFullYear(), out: UpcomingOccasion[] = [];
  for (const item of OCCASIONS) for (const y of [year, year + 1]) {
    const date = item.date(y), daysLeft = Math.round((date.getTime() - today.getTime()) / 86_400_000);
    if (daysLeft >= 0 && daysLeft <= horizonDays) out.push({ id: `${item.id}-${y}`, date, daysLeft, name: item.name, preset: item.preset, starter: item.starter, prepare: daysLeft <= 21 });
  }
  return out.sort((a, b) => a.daysLeft - b.daysLeft).slice(0, limit);
}
/** Today's calendar day in Riga as UTC midnight, so "days left" matches what Latvian users see. */
export function rigaToday(now = new Date()) {
  const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Riga' }).format(now).split('-').map(Number);
  return day(y, m, d);
}
