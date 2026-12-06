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

// ------------------------------------------------------------------ per-business occasions (content plan, 2026-11)

export type OccasionBusiness = 'polar' | 'homestory';

/**
 * Seasons of one business: a date WINDOW (inclusive, calendar days) rather than one day — «темнеет в 16:00» is a theme for weeks.
 * Hints only describe the season; offer terms, prices and dates are never invented here (the owner's own dates live in
 * `trend_cards` level=season kind=custom).
 */
type BizOccasion = { id: string; business: OccasionBusiness; from: (y: number) => Date; to: (y: number) => Date; name: Loc; hint: Loc; /** only for this audience */ lang?: 'ru' | 'lv' };

export const BUSINESS_OCCASIONS: BizOccasion[] = [
  // HomeStory
  { id: 'hs-heating', business: 'homestory', from: y => day(y, 10, 1), to: y => day(y, 10, 31), name: { ru: 'Старт отопительного сезона', lv: 'Apkures sezonas sākums', en: 'Heating season starts' }, hint: { ru: 'Батареи под окном: сухой воздух, желтеет тюль, шторы собирают пыль — уход и чистка тканей.', lv: 'Radiatori zem loga: sauss gaiss, aizkari dzeltē un krāj putekļus — kopšana un tīrīšana.', en: 'Radiators under the window: yellowing tulle, dust — fabric care and cleaning.' } },
  { id: 'hs-dark-16', business: 'homestory', from: y => day(y, 11, 1), to: y => day(y + 1, 1, 31), name: { ru: 'Темнеет в 16:00', lv: 'Tumst jau 16:00', en: 'Dark at 4 pm' }, hint: { ru: 'Короткий день: вечерний свет, блэкаут в спальне, уют без «аквариума» в окнах.', lv: 'Īsā diena: vakara gaisma, aptumšošana guļamistabā, mājīgums bez «akvārija» logos.', en: 'Short days: evening light, blackout in the bedroom, privacy.' } },
  { id: 'hs-xmas-cutoff', business: 'homestory', from: y => day(y, 12, 1), to: y => day(y, 12, 10), name: { ru: 'Свет и уют к праздникам', lv: 'Gaisma un mājīgums svētkiem', en: 'Light and cosiness for the holidays' }, hint: { ru: 'Идеи света и уюта к праздникам; «успеем к празднику» — только если мастерская дала крайнюю дату заказа, иначе тема «в январе — замер без спешки».', lv: 'Gaismas un mājīguma idejas svētkiem; «paspēsim līdz svētkiem» — tikai ja darbnīca devusi pasūtījuma termiņu, citādi «janvārī — uzmērīšana bez steigas».', en: 'Light and cosiness ideas for the holidays; «in time for the holidays» only with a cut-off date from the workshop, otherwise «measuring in January, no rush».' } },
  { id: 'hs-pre-holiday-clean', business: 'homestory', from: y => day(y, 12, 1), to: y => day(y, 12, 22), name: { ru: 'Шторы к гостям: чистка до праздников', lv: 'Aizkari pirms viesiem: tīrīšana pirms svētkiem', en: 'Curtains before guests' }, hint: { ru: 'Снять, почистить, повесить до праздничного стола: показать процесс и до/после. Сроки чистки — только из брифа мастерской.', lv: 'Noņemt, iztīrīt, pakārt pirms svētku galda. Termiņi — tikai no darbnīcas.', en: 'Take down, clean, rehang before the holiday table. Turnaround from the workshop only.' } },
  { id: 'hs-january', business: 'homestory', from: y => day(y, 1, 2), to: y => day(y, 1, 31), name: { ru: 'Новый год — новый интерьер', lv: 'Jauns gads — jauns interjers', en: 'New year, new interior' }, hint: { ru: 'После праздников: замер и планирование на тёмные недели, идеи света и фактуры. Без акций, пока их нет в брифе.', lv: 'Pēc svētkiem: uzmērīšana un plānošana, gaismas idejas.', en: 'After the holidays: measuring and planning, light and texture.' } },
  { id: 'hs-spring-clean', business: 'homestory', from: y => day(y, 3, 1), to: y => day(y, 4, 30), name: { ru: 'Весенняя мойка окон и чистка штор', lv: 'Pavasara logu mazgāšana un aizkaru tīrīšana', en: 'Spring windows and curtain cleaning' }, hint: { ru: 'Окна моют — шторы снимают: снять, почистить, повесить за один заход.', lv: 'Logus mazgā — aizkarus noņem: noņemt, iztīrīt, pakārt vienā reizē.', en: 'Windows get washed — curtains come down: take down, clean, rehang.' } },
  { id: 'hs-newbuild-spring', business: 'homestory', from: y => day(y, 4, 1), to: y => day(y, 6, 30), name: { ru: 'Сдача новостроек', lv: 'Jauno projektu nodošana', en: 'New-build handovers' }, hint: { ru: 'Новая квартира с пустыми окнами: с чего начать — замер, карниз, свет.', lv: 'Jauns dzīvoklis ar tukšiem logiem: no kā sākt — uzmērīšana, karniss, gaisma.', en: 'A new flat with bare windows: measuring, rails, light.' } },
  { id: 'hs-newbuild-autumn', business: 'homestory', from: y => day(y, 9, 1), to: y => day(y, 11, 30), name: { ru: 'Сдача новостроек', lv: 'Jauno projektu nodošana', en: 'New-build handovers' }, hint: { ru: 'Новая квартира к зиме: шторы до холодов — замер и монтаж.', lv: 'Jauns dzīvoklis ziemai: aizkari pirms aukstuma — uzmērīšana un montāža.', en: 'A new flat before winter: measuring and fitting.' } },
  // Polar
  { id: 'pr-first-frost', business: 'polar', from: y => day(y, 11, 1), to: y => day(y, 12, 15), name: { ru: 'Первые морозы и снег', lv: 'Pirmās salnas un sniegs', en: 'First frost and snow' }, hint: { ru: 'Вода в купели теплее воздуха: снег, пар, тишина — показать, как это ощущается.', lv: 'Ūdens kublā siltāks par gaisu: sniegs, tvaiks, klusums.', en: 'The water is warmer than the air: snow, steam, silence.' } },
  { id: 'pr-dark-mornings', business: 'polar', from: y => day(y, 11, 15), to: y => day(y + 1, 2, 15), name: { ru: 'Тёмные утра', lv: 'Tumšie rīti', en: 'Dark mornings' }, hint: { ru: 'Утро до рассвета: ритуал холода и тепла перед работой, свет, пар, чай.', lv: 'Rīts pirms rītausmas: aukstuma un siltuma rituāls pirms darba.', en: 'Before sunrise: a cold-and-warm ritual before work.' } },
  { id: 'pr-resolutions', business: 'polar', from: y => day(y, 1, 2), to: y => day(y, 1, 31), name: { ru: 'Новогодние решения', lv: 'Jaungada apņemšanās', en: 'New Year resolutions' }, hint: { ru: 'Новый ритуал недели вместо громких обещаний: как начать и не бросить.', lv: 'Jauns nedēļas rituāls lielu solījumu vietā: kā sākt un neatmest.', en: 'A weekly ritual instead of big promises.' } },
  { id: 'pr-gift', business: 'polar', from: y => day(y, 12, 1), to: y => day(y, 12, 22), name: { ru: 'Подарить ритуал', lv: 'Dāvināt rituālu', en: 'Gift a ritual' }, hint: { ru: 'Подарочный сертификат как «подарить опыт, а не вещь»: тишина, пар, команда. Условия и цены — только из прайса. Без нажима и без обещаний про самочувствие.', lv: 'Dāvanu karte kā pieredze, nevis lieta. Nosacījumi tikai no cenrāža.', en: 'A gift card as a shared experience. Terms from the price list only.' } },
  { id: 'pr-year-end', business: 'polar', from: y => day(y, 12, 26), to: y => day(y, 12, 31), name: { ru: 'Проводить год', lv: 'Pavadīt gadu', en: 'See the year out' }, hint: { ru: 'Тихий итог года: что запомнилось в клубе, зимние кадры, спокойный график на праздники (часы работы — от владельца).', lv: 'Gada klusais kopsavilkums. Darba laiks — no īpašnieka.', en: 'A quiet year recap. Opening hours from the owner.' } },
  { id: 'pr-epiphany', business: 'polar', lang: 'ru', from: y => day(y, 1, 12), to: y => day(y, 1, 19), name: { ru: 'Крещение (19 января)', lv: 'Kristības (19. janvāris, krievvalodīgajiem)', en: 'Epiphany (19 Jan, Orthodox)' }, hint: { ru: 'Традиция окунания: по-нашему — спокойно, с дыханием, с тренером и правилами безопасности.', lv: 'Iegremdēšanās tradīcija: mierīgi, ar elpošanu un drošības noteikumiem.', en: 'The plunge tradition, done calmly with breathing and safety rules.' } },
  { id: 'pr-marathon', business: 'polar', from: y => day(y, 5, 1), to: y => day(y, 5, 31), name: { ru: 'Рижский марафон', lv: 'Rīgas maratons', en: 'Riga Marathon' }, hint: { ru: 'После забега: холод, тепло и тишина — ощущения и ритуал, без медицинских обещаний.', lv: 'Pēc skrējiena: aukstums, siltums un klusums — sajūtas un rituāls.', en: 'After the race: cold, warmth, silence — sensations, no medical claims.' } },
  { id: 'pr-jani-pirts', business: 'polar', from: y => day(y, 6, 10), to: y => day(y, 6, 24), name: { ru: 'Jāņi и pirts', lv: 'Jāņi un pirts', en: 'Midsummer and pirts' }, hint: { ru: 'Банная традиция Лиго: пар, венок, холодная вода после — атмосфера и правила.', lv: 'Līgo pirts tradīcija: tvaiks, vainags, auksts ūdens pēc tam.', en: 'Midsummer sauna tradition: steam, wreaths, cold water after.' } },
];

export type BusinessOccasion = { id: string; business: OccasionBusiness; from: string; to: string; name: Loc; hint: Loc; lang?: 'ru' | 'lv' };
const ymdOf = (d: Date) => d.toISOString().slice(0, 10);

/** Seasons of a business whose window overlaps [from, from+days) (calendar days YYYY-MM-DD). */
export function businessOccasions(business: OccasionBusiness, from: string, days: number): BusinessOccasion[] {
  const start = new Date(`${from}T00:00:00Z`), end = new Date(start.getTime() + days * 86_400_000);
  const out: BusinessOccasion[] = [];
  for (const o of BUSINESS_OCCASIONS) {
    if (o.business !== business) continue;
    for (const y of [start.getUTCFullYear() - 1, start.getUTCFullYear(), start.getUTCFullYear() + 1]) {
      const a = o.from(y), b = o.to(y);
      if (a.getTime() < end.getTime() && b.getTime() >= start.getTime()) out.push({ id: `${o.id}-${y}`, business, from: ymdOf(a), to: ymdOf(b), name: o.name, hint: o.hint, ...(o.lang ? { lang: o.lang } : {}) });
    }
  }
  return out.sort((x, y) => x.from.localeCompare(y.from));
}

/** Retail days that are not about Polar (a recovery club has no «адрес магазина», «подарки к 1 сентября» or a Black Friday sale). */
const POLAR_SKIP = new Set(['black-friday', 'cyber-monday', 'knowledge-day', 'fathers-day', 'mothers-day', 'valentine']);
const POLAR_STARTER: Record<string, Loc> = {
  'new-year': { ru: 'Новогодняя атмосфера клуба: пар, снег, тишина и пожелание на год. Идея: ', lv: 'Jaungada noskaņa klubā: tvaiks, sniegs, klusums un vēlējums gadam. Ideja: ', en: 'New Year at the club: steam, snow, silence and a wish. Idea: ' },
  'womens-day': { ru: '8 марта в клубе: время для себя — ритуал, тепло и тишина. Тема: ', lv: '8. marts klubā: laiks sev — rituāls, siltums un klusums. Tēma: ', en: '8 March at the club: time for yourself. Topic: ' },
  'clocks-spring': { ru: 'Светлые утра: как сдвинуть свой ритуал холода и тепла на весну. Тема: ', lv: 'Gaišie rīti: kā pārcelt savu aukstuma un siltuma rituālu uz pavasari. Tēma: ', en: 'Bright mornings: moving your ritual to spring. Topic: ' },
  'easter': { ru: 'Пасхальные выходные в клубе: спокойный ритуал и атмосфера. Идея: ', lv: 'Lieldienu brīvdienas klubā: mierīgs rituāls un noskaņa. Ideja: ', en: 'Easter weekend at the club: a calm ritual. Idea: ' },
  'jani': { ru: 'Лиго и Яновы дни: пар, венки, холодная вода после бани. Идея: ', lv: 'Līgo un Jāņi: tvaiks, vainagi, auksts ūdens pēc pirts. Ideja: ', en: 'Midsummer: steam, wreaths, cold water after the sauna. Idea: ' },
  'clocks-autumn': { ru: 'Тёмные вечера: тёплый ритуал после работы. Тема: ', lv: 'Tumšie vakari: silts rituāls pēc darba. Tēma: ', en: 'Dark evenings: a warm ritual after work. Topic: ' },
  'independence': { ru: 'День провозглашения Латвии: тишина, огни, наша природа. Идея: ', lv: 'Latvijas proklamēšanas diena: klusums, gaismas, mūsu daba. Ideja: ', en: "Latvia's Independence Day: silence, lights, nature. Idea: " },
  'solstice': { ru: 'Самая длинная ночь: пар, свет и холодная вода в темноте. Тема: ', lv: 'Garākā nakts: tvaiks, gaisma un auksts ūdens tumsā. Tēma: ', en: 'The longest night: steam, light and cold water. Topic: ' },
  'christmas': { ru: 'Рождество в клубе: праздничная атмосфера и сертификат как подарок — условия только из прайса. Тема: ', lv: 'Ziemassvētki klubā: svētku noskaņa un dāvanu karte — nosacījumi tikai no cenrāža. Tēma: ', en: 'Christmas at the club: atmosphere; gift card terms from the price list only. Topic: ' },
  'new-year-eve': { ru: 'Проводить год: последний ритуал года в клубе. Идея: ', lv: 'Pavadīt gadu: gada pēdējais rituāls klubā. Ideja: ', en: 'Seeing the year out: the last ritual of the year. Idea: ' },
};

/** `upcomingOccasions` as one business sees them: Polar without retail days and with its own starters; HomeStory as is. */
export function upcomingOccasionsFor(business: OccasionBusiness, today: Date, horizonDays = 60, limit = 6): UpcomingOccasion[] {
  const all = upcomingOccasions(today, horizonDays, 99);
  const list = business === 'polar'
    ? all.filter((o) => !POLAR_SKIP.has(o.id.replace(/-\d{4}$/, ''))).map((o) => ({ ...o, starter: POLAR_STARTER[o.id.replace(/-\d{4}$/, '')] ?? o.starter }))
    : all;
  return list.slice(0, limit);
}
