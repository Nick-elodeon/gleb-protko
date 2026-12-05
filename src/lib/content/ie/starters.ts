/**
 * One-click goals for the plan composer («Собрать неделю» → «Цель недели»). Built only from what the panel knows about each business:
 * no prices, dates or promises are invented. Clicking fills the field; it never starts the plan by itself.
 */
export type IdeaStarter = { label: string; goal: string };

const COMMON: IdeaStarter[] = [
  { label: "Больше заявок", goal: "Больше заявок: в каждой идее один понятный следующий шаг, без выдуманных цен и скидок." },
  { label: "Частые вопросы", goal: "Ответить на частые вопросы клиентов: вопрос в первой фразе, короткий честный ответ." },
  { label: "За кадром", goal: "Показать, как мы работаем: процесс, руки мастера, детали — без лишних обещаний." },
  { label: "Охват новых людей", goal: "Охват новых людей: больше Reels и вопросов в Threads, которые хочется переслать." },
];
const BY_BUSINESS: Record<string, IdeaStarter[]> = {
  homestory: [
    { label: "Как выбрать ткань", goal: "Помочь выбрать ткань и шторы: сравнения «А или Б», частые ошибки, до и после." },
    { label: "Химчистка штор", goal: "Рассказать про химчистку штор и уход: как это устроено, когда пора, что можно сделать самому." },
  ],
  polar: [
    { label: "Первый визит", goal: "Снять страх первого визита: как проходит сеанс, что взять, правила безопасности. Без обещаний здоровья." },
    { label: "Атмосфера клуба", goal: "Атмосфера клуба: тишина, пар, холодная вода, команда — ощущения и ритуал, без обещаний здоровья." },
  ],
};

export function ideaStarters(businesses: readonly string[]): IdeaStarter[] {
  const own = businesses.length === 1 ? BY_BUSINESS[businesses[0]] ?? [] : [];
  return [...own, ...COMMON].slice(0, 6);
}
