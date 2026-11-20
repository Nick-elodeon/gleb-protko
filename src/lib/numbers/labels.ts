/**
 * Names, short sources and «?» texts of the owner numbers (03-spec §5.2). RU is the source; LV is a draft for a native reader
 * (`01-glossary.csv`). Plain words, no variable names. P10 moves these into `lib/copy/terms.ts`.
 */
export type NumKey = "received" | "owed" | "newLeads" | "adLeads" | "adSpend" | "costPerLead" | "platformResults" | "revenueNet" | "altegioEstimate" | "profit";

export type NumLabel = { ru: string; lv: string; tipRu: string; tipLv: string; sourceRu: string; sourceLv: string };

export const NUM_LABELS: Record<NumKey, NumLabel> = {
  received: {
    ru: "Получено", lv: "Saņemts", sourceRu: "Платежи в журнале", sourceLv: "Maksājumu žurnāls",
    tipRu: "Деньги, которые пришли: платежи из журнала с НДС, минус возвраты. Визиты Polar без внесённой оплаты сюда не входят, они показаны отдельной строкой как оценка.",
    tipLv: "Ienākusī nauda: maksājumi no žurnāla ar PVN, atskaitot atmaksas. Polar vizītes bez ievadīta maksājuma šeit neietilpst, tās ir atsevišķi kā novērtējums.",
  },
  owed: {
    ru: "Нам должны", lv: "Mums parādā", sourceRu: "Заказы и счета", sourceLv: "Pasūtījumi un rēķini",
    tipRu: "Сколько клиенты ещё не заплатили: остаток по заказам HomeStory (в том числе без счёта) и счета без заказа. Счёт заказа второй раз не прибавляется.",
    tipLv: "Cik klienti vēl nav samaksājuši: HomeStory pasūtījumu atlikums (arī bez rēķina) un rēķini bez pasūtījuma. Pasūtījuma rēķins netiek pieskaitīts otrreiz.",
  },
  newLeads: {
    ru: "Новые заявки", lv: "Jauni pieteikumi", sourceRu: "Новые клиенты в CRM", sourceLv: "Jaunie klienti CRM",
    tipRu: "Люди, которые впервые появились в CRM за период, из любого канала. Один человек считается один раз.",
    tipLv: "Cilvēki, kas pirmo reizi parādījušies CRM periodā, no jebkura kanāla. Katrs cilvēks tiek skaitīts vienreiz.",
  },
  adLeads: {
    ru: "Заявки с рекламы", lv: "Pieteikumi no reklāmas", sourceRu: "Сделки в CRM с меткой рекламы", sourceLv: "CRM darījumi ar reklāmas atzīmi",
    tipRu: "Сделки в CRM, у которых есть метка рекламы: форма Meta или кампания. Это заявки, подтверждённые у вас, а не счёт рекламного кабинета.",
    tipLv: "CRM darījumi ar reklāmas atzīmi: Meta forma vai kampaņa. Tie ir jums apstiprināti pieteikumi, nevis reklāmas konta skaitlis.",
  },
  adSpend: {
    ru: "Потрачено на рекламу", lv: "Iztērēts reklāmai", sourceRu: "Кабинеты Meta и Google, без НДС", sourceLv: "Meta un Google konti, bez PVN",
    tipRu: "Расход по данным рекламных кабинетов Meta и Google, без НДС. Данные обновляются утром, сегодняшний день не входит.",
    tipLv: "Izdevumi pēc Meta un Google reklāmas kontu datiem, bez PVN. Dati atjaunojas no rīta, šodiena neietilpst.",
  },
  costPerLead: {
    ru: "Цена заявки", lv: "Pieteikuma cena", sourceRu: "Расход ÷ заявки с рекламы в CRM", sourceLv: "Izdevumi ÷ reklāmas pieteikumi CRM",
    tipRu: "Расход на рекламу, делённый на заявки с рекламы в CRM за тот же период. Пока заявок меньше пяти, цену не показываем: она будет случайной.",
    tipLv: "Reklāmas izdevumi, dalīti ar reklāmas pieteikumiem CRM tajā pašā periodā. Kamēr pieteikumu ir mazāk par pieciem, cenu nerādām.",
  },
  platformResults: {
    ru: "Обращения по данным кабинета", lv: "Pieteikumi pēc konta datiem", sourceRu: "По данным Meta: формы и переписки", sourceLv: "Pēc Meta datiem: formas un sarakste",
    tipRu: "Сколько обращений насчитал сам рекламный кабинет. Meta считает формы и переписки, Google считает «конверсии» по своей модели. Эти числа нельзя складывать и нельзя называть заявками.",
    tipLv: "Cik pieteikumu saskaitījis pats reklāmas konts. Meta skaita formas un sarakstes, Google skaita «konversijas» pēc sava modeļa. Šos skaitļus nedrīkst summēt.",
  },
  revenueNet: {
    ru: "Выручка без НДС", lv: "Ieņēmumi bez PVN", sourceRu: "Платежи в журнале, без НДС", sourceLv: "Maksājumu žurnāls, bez PVN",
    tipRu: "Те же платежи без НДС. Для отчёта и бухгалтера.", tipLv: "Tie paši maksājumi bez PVN. Atskaitei un grāmatvedim.",
  },
  altegioEstimate: {
    ru: "Визиты Polar без внесённой оплаты", lv: "Polar vizītes bez ievadīta maksājuma", sourceRu: "Оценка по прайсу записи", sourceLv: "Novērtējums pēc pieraksta cenas",
    tipRu: "Визиты, которые состоялись, но оплаты в журнале нет. Сумма взята из цены записи в Altegio, это оценка, а не поступления.",
    tipLv: "Vizītes, kas notikušas, bet maksājuma žurnālā nav. Summa ņemta no pieraksta cenas Altegio, tas ir novērtējums, nevis ienākumi.",
  },
  profit: {
    ru: "Прибыль", lv: "Peļņa", sourceRu: "Платежи минус расходы и реклама", sourceLv: "Maksājumi mīnus izdevumi un reklāma",
    tipRu: "Получено без НДС минус расходы без НДС и реклама. Реклама считается один раз: по кабинету или по счёту платформы. Пока бухгалтер не ответил, НДС с рекламы считаем не возвращаемым: это допущение.",
    tipLv: "Saņemtais bez PVN mīnus izdevumi bez PVN un reklāma. Reklāma tiek skaitīta vienreiz: pēc konta vai platformas rēķina. Kamēr grāmatvedis nav atbildējis, reklāmas PVN uzskatām par neatgūstamu: tas ir pieņēmums.",
  },
};
