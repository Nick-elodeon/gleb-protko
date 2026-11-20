/**
 * Строки бота по языку получателя (`users.locale`, 03-spec §9). Каркас минимальный: RU — как было в боте, LV — черновик для
 * носителя (термины из `01-glossary.csv`). Нет LV-строки — берётся RU (экран не ломается). Склонения: `trn` (ключ.one/few/many для RU,
 * ключ.one/other для LV).
 */
import { normalizeLocale, type Locale } from "../locale";

type Dict = Record<string, string>;

const RU: Dict = {
  "brief.title": "Утро · {date}",
  "evening.title": "Вечер · {date}",
  "week.title": "Неделя · {date}",
  "brief.calm": "Спокойный день: решений нет.",
  "brief.decisions": "Ждут вас: {n}",
  "brief.more": "…и ещё {n} в панели",
  "brief.night": "ИИ за ночь сделал {n}, потратил {cost}",
  "brief.night.none": "ИИ за ночь ничего не делал и ничего не потратил",
  "evening.done": "Решено за день: {n}",
  "evening.waiting": "Ждут вас: {n}",
  "evening.ai": "ИИ за день: {actions}, потратил {cost}",
  "evening.ai.none": "ИИ за день ничего не делал",
  "btn.yes": "Да",
  "btn.no": "Нет",
  "btn.comment": "Комментарий",
  "btn.open": "Открыть",
  "btn.more": "Подробнее",
  "btn.panel": "Открыть панель",
  "btn.decisions": "Решения ({n})",
  "btn.green": "Одобрить безопасные ({n})",
  "btn.undo": "Отменить",
  "card.title": "Нужно решение",
  "card.by.ai": "ИИ предложил",
  "card.by.rule": "Правило предложило",
  "card.by.human": "Предложил {name}",
  "card.what": "Что будет: {text}",
  "card.why": "Почему: {text}",
  "card.polar.client": "Вопрос клиента Polar ждёт в панели",
  "card.polar.other": "Решение по Polar ждёт в панели",
  "card.client": "Вопрос клиента ждёт в панели",
  "card.other": "Решение ждёт в панели",
  "notif.polar": "Событие Polar ждёт в панели",
  "card.openonly": "Текст клиенту или деньги: решение — в панели.",
  "card.other.decides": "Решает другой человек: здесь можно только открыть.",
  "card.comment.ask": "Напишите или наговорите комментарий ответом на это сообщение. Карточка закроется как «Нет» с вашим текстом.",
  "card.comment.learn": "ИИ учтёт это в следующий раз.",
  "card.comment.saved": "Комментарий записан. Предложение закрыто как «Нет».",
  "card.comment.added": "Комментарий добавлен к решению.",
  "card.comment.late": "Это уже решено. Комментарий добавлен к решению.",
  "card.after.yes": "Одобрено",
  "card.after.no": "Отклонено",
  "card.after.ask": "Хотите добавить пожелание? Ответьте на это сообщение текстом или голосом.",
  "voice.label": "Голос распознаёт внешний сервис",
  "voice.polar": "Голосом о клиентах Polar не отвечаем: напишите текстом.",
  "journal.title": "Что сделал ИИ",
  "journal.empty": "За последние 3 дня ИИ и правила ничего не делали.",
  "journal.undo.ok": "Отменено: ничего не ушло",
  "journal.undo.late": "Уже поздно: окно отмены закрылось",
  "journal.noaccess": "Журнал доступен владельцу.",
  "src.ai": "ИИ",
  "src.rule": "Правило",
  "src.human": "Вы",
};

const LV: Dict = {
  "brief.title": "Rīts · {date}",
  "evening.title": "Vakars · {date}",
  "week.title": "Nedēļa · {date}",
  "brief.calm": "Mierīga diena: lēmumu nav.",
  "brief.decisions": "Jūsu lēmumi: {n}",
  "brief.more": "…un vēl {n} panelī",
  "brief.night": "AI pa nakti paveica {n}, iztērēja {cost}",
  "brief.night.none": "AI pa nakti neko nedarīja un neko netērēja",
  "evening.done": "Šodien izlemts: {n}",
  "evening.waiting": "Gaida jūs: {n}",
  "evening.ai": "AI šodien: {actions}, iztērēja {cost}",
  "evening.ai.none": "AI šodien neko nedarīja",
  "btn.yes": "Jā",
  "btn.no": "Nē",
  "btn.comment": "Komentārs",
  "btn.open": "Atvērt",
  "btn.more": "Plašāk",
  "btn.panel": "Atvērt paneli",
  "btn.decisions": "Lēmumi ({n})",
  "btn.green": "Apstiprināt drošos ({n})",
  "btn.undo": "Atcelt",
  "card.title": "Vajadzīgs lēmums",
  "card.by.ai": "AI ieteica",
  "card.by.rule": "Noteikums ieteica",
  "card.by.human": "Ieteica {name}",
  "card.what": "Kas notiks: {text}",
  "card.why": "Kāpēc: {text}",
  "card.polar.client": "Polar klienta jautājums gaida panelī",
  "card.polar.other": "Polar lēmums gaida panelī",
  "card.client": "Klienta jautājums gaida panelī",
  "card.other": "Lēmums gaida panelī",
  "notif.polar": "Polar notikums gaida panelī",
  "card.openonly": "Teksts klientam vai nauda: lēmums panelī.",
  "card.other.decides": "Lemj cits cilvēks: šeit var tikai atvērt.",
  "card.comment.ask": "Uzrakstiet vai ierunājiet komentāru, atbildot uz šo ziņu. Kartīte aizvērsies kā «Nē» ar jūsu tekstu.",
  "card.comment.learn": "AI to ņems vērā nākamreiz.",
  "card.comment.saved": "Komentārs saglabāts. Ieteikums aizvērts kā «Nē».",
  "card.comment.added": "Komentārs pievienots lēmumam.",
  "card.comment.late": "Tas jau izlemts. Komentārs pievienots lēmumam.",
  "card.after.yes": "Apstiprināts",
  "card.after.no": "Noraidīts",
  "card.after.ask": "Vēlaties pievienot vēlmi? Atbildiet uz šo ziņu ar tekstu vai balsi.",
  "voice.label": "Balsi atpazīst ārējs pakalpojums",
  "voice.polar": "Par Polar klientiem ar balsi neatbildam: rakstiet tekstu.",
  "journal.title": "Ko izdarīja AI",
  "journal.empty": "Pēdējās 3 dienās AI un noteikumi neko nedarīja.",
  "journal.undo.ok": "Atcelts: nekas netika nosūtīts",
  "journal.undo.late": "Par vēlu: atcelšanas logs ir aizvērts",
  "journal.noaccess": "Žurnāls pieejams īpašniekam.",
  "src.ai": "AI",
  "src.rule": "Noteikums",
  "src.human": "Jūs",
};

const DICT: Record<Locale, Dict> = { ru: RU, lv: LV };

export const localeOf = (u: { locale?: string | null } | null | undefined): Locale => normalizeLocale(u?.locale);

/** Строка по ключу и языку; нет в LV — берём RU; нет и там — сам ключ (видно в тесте, не пустая строка). */
export function tr(locale: Locale, key: string, params: Record<string, string | number> = {}): string {
  const s = DICT[locale]?.[key] ?? RU[key] ?? key;
  return s.replace(/\{(\w+)\}/g, (_, k: string) => (params[k] != null ? String(params[k]) : `{${k}}`));
}

/** Склонение: «N действие / действия / действий» (RU), «N darbība / darbības» (LV). */
export function plural(locale: Locale, n: number, forms: { ru: [string, string, string]; lv: [string, string] }): string {
  const a = Math.abs(n), m10 = a % 10, m100 = a % 100;
  if (locale === "lv") return `${n} ${m10 === 1 && m100 !== 11 ? forms.lv[0] : forms.lv[1]}`;
  const i = m10 === 1 && m100 !== 11 ? 0 : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? 1 : 2;
  return `${n} ${forms.ru[i]}`;
}

export const ACTIONS_WORD = { ru: ["действие", "действия", "действий"], lv: ["darbību", "darbības"] } as { ru: [string, string, string]; lv: [string, string] };
