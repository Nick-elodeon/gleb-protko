/**
 * Text of the health questionnaire, versioned in code (D-46, Q10). Pure: used by the public page and the service.
 *
 * !!! DRAFT v1 — «текст согласовать с юристом» (Q10). The list below is a typical set of questions about cold water, sauna and
 * breathing sessions, written by the developer; it is NOT medical advice and has not been approved by a lawyer or a doctor.
 * Before launch the owner approves the wording and which answers lead to «needs_review» / «blocked». A new wording = a new
 * `WAIVER_VERSION` (the old version stays readable for people who signed it).
 */
export const WAIVER_VERSION = "v1-draft";
export const WAIVER_DRAFT_NOTE = "Черновик v1: текст анкеты и правила допуска согласовать с юристом (Q10) до запуска.";

export type WaiverSeverity = "review" | "stop";
export type WaiverItem = { id: string; ru: string; severity: WaiverSeverity };

/** `stop` → result «нельзя» (the owner decides); `review` → «нужно решить»; nothing → «допущен». */
export const WAIVER_ITEMS: readonly WaiverItem[] = [
  { id: "heart", ru: "Заболевания сердца или сосудов (в том числе аритмия, порок сердца, тромбоз)", severity: "review" },
  { id: "pressure", ru: "Повышенное или пониженное давление", severity: "review" },
  { id: "pacemaker", ru: "Кардиостимулятор или другой имплантированный прибор", severity: "stop" },
  { id: "acute_event", ru: "Инфаркт, инсульт или операция на сердце за последние 6 месяцев", severity: "stop" },
  { id: "pregnancy", ru: "Беременность", severity: "review" },
  { id: "epilepsy", ru: "Эпилепсия, судороги или обмороки", severity: "review" },
  { id: "surgery", ru: "Операция или серьёзная травма за последние 3 месяца", severity: "review" },
  { id: "diabetes", ru: "Диабет", severity: "review" },
  { id: "respiratory", ru: "Астма или другие заболевания дыхательных путей", severity: "review" },
  { id: "cold_reaction", ru: "Аллергия на холод, болезнь Рейно или сильная реакция кожи на холод", severity: "review" },
  { id: "acute_illness", ru: "Острая болезнь сейчас: температура, воспаление, инфекция", severity: "stop" },
  { id: "wounds", ru: "Открытые раны или свежие швы", severity: "review" },
  { id: "medication", ru: "Приём лекарств, влияющих на сердце, давление или свёртываемость крови", severity: "review" },
];

export const WAIVER_ITEM_IDS: readonly string[] = WAIVER_ITEMS.map((i) => i.id);
export const itemLabel = (id: string): string => WAIVER_ITEMS.find((i) => i.id === id)?.ru ?? id;

/** Deterministic result from the items answered «yes» (no model, no free text involved). Unknown ids are ignored. */
export function evaluateWaiver(flagged: readonly string[]): "ok" | "needs_review" | "blocked" {
  const hit = WAIVER_ITEMS.filter((i) => flagged.includes(i.id));
  if (hit.some((i) => i.severity === "stop")) return "blocked";
  return hit.length ? "needs_review" : "ok";
}

/** Page text (dictionary with a `ru` fallback, like `t()` of the public zone). */
type Dict = Record<string, { ru: string; lv?: string; en?: string }>;
export const WAIVER_STRINGS: Dict = {
  title: { ru: "Анкета перед первым визитом" },
  lead: { ru: "Это нужно, чтобы мы безопасно провели процедуры: ледяную купель, сауну и дыхание. Займёт около минуты." },
  listTitle: { ru: "Мы спрашиваем, есть ли у вас:" },
  none: { ru: "Ничего из списка ко мне не относится" },
  some: { ru: "Что-то из списка относится ко мне" },
  someHint: { ru: "Отметьте то, что относится к вам" },
  note: { ru: "Уточнение (по желанию)" },
  nameLabel: { ru: "Ваше имя и фамилия" },
  agree: { ru: "Подтверждаю, что ответы верны, и даю согласие на обработку сведений о здоровье для допуска к процедурам. Данные хранятся не дольше 12 месяцев после моего последнего визита." },
  disclaimer: { ru: "Мы не даём медицинских советов. Если вы сомневаетесь, посоветуйтесь с врачом. Администратор может уточнить ответы перед визитом." },
  submit: { ru: "Подписать анкету" },
  thanks: { ru: "Спасибо, анкета принята" },
  thanksText: { ru: "Если нужно что-то уточнить, администратор свяжется с вами до визита." },
  needSome: { ru: "Отметьте пункты или выберите «Ничего из списка ко мне не относится»." },
};
