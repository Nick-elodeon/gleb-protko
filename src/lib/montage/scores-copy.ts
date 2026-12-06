import type { EntryLanguage } from './entry-language';
import type { MontageScoreKey, Reason, ReasonCode, Tip } from './scores';

/**
 * Words of the montage scores (MONTAGE-GENRES §6.4, MG4) in ru, en and lv. «ИИ», never the model's name; the feature is «Автомонтаж».
 * The wording of the capped caption and of «оценка ИИ» comes from the idea engine copy (same sentence, same meaning): see montage-scores.tsx.
 */
type Row = readonly [string, string, string];
const col = { ru: 0, en: 1, lv: 2 } as const;
/** numbers keep the decimal comma in ru and lv */
const fill = (text: string, vars: Record<string, string | number>, language: EntryLanguage) => text.replace(/\{(\w+)\}/gu, (_m, key: string) => { const v = vars[key] ?? ''; return typeof v === 'number' && language !== 'en' ? String(v).replace('.', ',') : String(v); });

type Key = 'group' | 'hook' | 'tempo' | 'sell' | 'notGoal' | 'tempoLater' | 'basisHook' | 'basisTempo' | 'basisSell' | 'basisNote' | 'raise' | 'raiseNone' | 'apply' | 'applying' | 'aiNote' | 'judging' | 'numbersBanner' | 'readOnly' | 'title' | 'none' | 'dataKind' | 'dataKindBrand' | 'basisData' | 'basisDataBrand' | 'dataCaption';
const TEXT: Record<Key, Row> = {
  group: ['Оценки монтажа', 'Montage scores', 'Montāžas vērtējumi'],
  hook: ['Сила хука', 'Hook strength', 'Āķa spēks'],
  tempo: ['Темп и удержание', 'Pace and retention', 'Temps un noturēšana'],
  sell: ['Продающая сила', 'Selling power', 'Pārdošanas spēks'],
  notGoal: ['не цель жанра', 'not the genre\'s goal', 'nav žanra mērķis'],
  tempoLater: ['откроется после доступа к статистике просмотров', 'unlocks once view statistics are connected', 'atvērsies pēc skatījumu statistikas pieejas'],
  basisHook: ['Первые 2 секунды ролика', 'The first 2 seconds of the video', 'Video pirmās 2 sekundes'],
  basisTempo: ['Ритм, паузы, длина и развязка', 'Rhythm, pauses, length and payoff', 'Ritms, pauzes, garums un atrisinājums'],
  basisSell: ['Призыв, товар и числа в анимациях', 'Call to action, product and numbers on plaques', 'Aicinājums, prece un skaitļi animācijās'],
  basisNote: ['Считает программа по готовому ролику, ИИ цифры не пишет. Лайки не равны удержанию, поэтому без статистики шкала остаётся оценкой.', 'Code measures the finished video; the AI writes no numbers. Likes are not retention, so without statistics a scale stays an estimate.', 'Skaitļus aprēķina programma pēc gatavā video, MI tos neraksta. Patīkšanas nav noturēšana, tāpēc bez statistikas skala paliek novērtējums.'],
  raise: ['Что поднять', 'What to improve', 'Ko uzlabot'],
  raiseNone: ['Явных слабых мест нет: оценки считаются по правилам, остальное покажут публикации.', 'No clear weak spots: the scores follow the rules, publishing will show the rest.', 'Skaidru vājo vietu nav: vērtējumi pēc noteikumiem, pārējo parādīs publikācijas.'],
  apply: ['Применить', 'Apply', 'Piemērot'],
  applying: ['Применяем…', 'Applying…', 'Piemērojam…'],
  aiNote: ['правка ИИ', 'AI edit', 'MI labojums'],
  judging: ['Оцениваем начало и содержание…', 'Rating the start and the content…', 'Vērtējam sākumu un saturu…'],
  numbersBanner: ['В анимации число, которого нет в речи ({numbers}). Поправьте.', 'A plaque shows a number nobody said ({numbers}). Fix it.', 'Animācijā ir skaitlis, kura runā nav ({numbers}). Izlabojiet.'],
  readOnly: ['Применить подсказки можно в редакторе.', 'Open the editor to apply the tips.', 'Padomus var piemērot redaktorā.'],
  title: ['Оценки монтажа', 'Montage scores', 'Montāžas vērtējumi'],
  none: ['оценить нечем', 'nothing to measure yet', 'vēl nav ko mērīt'],
  dataKind: ['по вашим {n} роликам', 'from your {n} videos', 'pēc jūsu {n} video'],
  dataKindBrand: ['по вашим {n} роликам (разные жанры)', 'from your {n} videos (all genres)', 'pēc jūsu {n} video (dažādi žanri)'],
  basisData: ['Начальная оценка по правилам сдвинута тем, что реально набрали ваши опубликованные ролики этого жанра: реакции на подписчика против ваших обычных Reels.', 'The rule-based start is moved by what your published videos of this genre really earned: reactions per follower against your usual Reels.', 'Sākotnējais vērtējums pēc noteikumiem ir nobīdīts ar to, ko jūsu publicētie šī žanra video patiešām ieguva: reakcijas uz sekotāju pret jūsu parastajiem Reels.'],
  basisDataBrand: ['Начальная оценка по правилам сдвинута тем, что набрали все ваши опубликованные ролики: у этого жанра своих замеров пока мало.', 'The rule-based start is moved by what all your published videos earned: this genre has too few results of its own yet.', 'Sākotnējais vērtējums pēc noteikumiem ir nobīdīts ar to, ko ieguva visi jūsu publicētie video: šim žanram pašam mērījumu vēl maz.'],
  dataCaption: ['Штрих и «оценка ИИ» остаются у шкал без своих данных; «Темп и удержание» откроется после доступа к статистике просмотров.', 'Dashed «AI estimate» stays on the scales without your own data; «Pace and retention» unlocks once view statistics are connected.', 'Svītrotais «MI vērtējums» paliek skalām bez jūsu datiem; «Temps un noturēšana» atvērsies pēc skatījumu statistikas pieejas.'],
};

/** Reason lines for the «?»: [good, bad]. {placeholders} are filled from Reason.params. */
const REASON: Record<ReasonCode, readonly [Row, Row]> = {
  firstWord: [['Первое слово через {sec} с ✓', 'First word after {sec} s ✓', 'Pirmais vārds pēc {sec} s ✓'], ['Первое слово только через {sec} с: сократите начало', 'The first word comes only after {sec} s: trim the start', 'Pirmais vārds tikai pēc {sec} s: saīsiniet sākumu']],
  hookVisual: [['Надпись или движение в первые секунды ✓', 'A text or motion in the first seconds ✓', 'Uzraksts vai kustība pirmajās sekundēs ✓'], ['В первых секундах нет надписи-хука', 'No hook text in the first seconds', 'Pirmajās sekundēs nav āķa uzraksta']],
  hookWords: [['Хук из {n} слов ✓', 'A hook of {n} words ✓', 'Āķis no {n} vārdiem ✓'], ['В хуке {n} слов: лучше от 2 до 6', 'The hook has {n} words: 2 to 6 works best', 'Āķī ir {n} vārdi: labāk 2 līdz 6']],
  hookPattern: [['Тип хука подтверждён словами ✓', 'The hook type is confirmed by the words ✓', 'Āķa veids apstiprināts ar vārdiem ✓'], ['Заявленный тип хука в словах не найден', 'The declared hook type is not found in the words', 'Deklarētais āķa veids vārdos nav atrasts']],
  judgeHook: [['Оценка ИИ первых секунд: {n} из 5 ✓', 'AI rating of the first seconds: {n} of 5 ✓', 'MI vērtējums pirmajām sekundēm: {n} no 5 ✓'], ['Оценка ИИ первых секунд: {n} из 5', 'AI rating of the first seconds: {n} of 5', 'MI vērtējums pirmajām sekundēm: {n} no 5']],
  pace: [['{pct}% интервалов между событиями в темпе жанра ✓', '{pct}% of the gaps between events fit the genre pace ✓', '{pct}% intervālu starp notikumiem atbilst žanra tempam ✓'], ['Только {pct}% интервалов в темпе жанра: есть долгие куски без событий', 'Only {pct}% of the gaps fit the genre pace: some stretches have no events', 'Tikai {pct}% intervālu atbilst žanra tempam: ir gari posmi bez notikumiem']],
  deadAir: [['Мёртвых пауз почти нет ({pct}%) ✓', 'Almost no dead air ({pct}%) ✓', 'Gandrīz nav mirušo pauzu ({pct}%) ✓'], ['Пауз {sec} с ({pct}% ролика): их можно вырезать', 'Pauses of {sec} s ({pct}% of the video) can be cut', 'Pauzes {sec} s ({pct}% video): tās var izgriezt']],
  length: [['Длина {sec} с в норме жанра ({lo}–{hi} с) ✓', 'Length {sec} s is within the genre range ({lo}–{hi} s) ✓', 'Garums {sec} s ir žanra normā ({lo}–{hi} s) ✓'], ['Длина {sec} с, для жанра лучше {lo}–{hi} с', 'Length {sec} s, the genre works best at {lo}–{hi} s', 'Garums {sec} s, žanram labāk {lo}–{hi} s']],
  payoff: [['Развязка есть и стоит не в самом конце ✓', 'The payoff is there and not at the very end ✓', 'Atrisinājums ir un nav pašās beigās ✓'], ['Развязки нет или она слишком поздно (для скетча: нет реакции после шутки)', 'No payoff, or it comes too late (for a sketch: no reaction after the joke)', 'Atrisinājuma nav vai tas ir par vēlu (skečam: nav reakcijas pēc joka)']],
  captions: [['Титры видны {pct}% речи ✓', 'Captions cover {pct}% of the speech ✓', 'Titri redzami {pct}% runas ✓'], ['Титры видны только {pct}% речи, цель 85%', 'Captions cover only {pct}% of the speech, the target is 85%', 'Titri redzami tikai {pct}% runas, mērķis 85%']],
  overload: [['Анимации не мешают друг другу ✓', 'The plaques do not crowd each other ✓', 'Animācijas netraucē viena otrai ✓'], ['Слишком много анимаций или две сразу', 'Too many plaques, or two at once', 'Pārāk daudz animāciju vai divas reizē']],
  cta: [['Один призыв в конце ✓', 'One call to action at the end ✓', 'Viens aicinājums beigās ✓'], ['Призывов: {n}. Нужен один, в последних секундах', 'Calls to action: {n}. One is needed, in the last seconds', 'Aicinājumu: {n}. Vajag vienu, pēdējās sekundēs']],
  product: [['Название товара звучит и показано рядом ✓', 'The product name is spoken and shown nearby ✓', 'Preces nosaukums skan un ir parādīts blakus ✓'], ['Название товара не показано там, где звучит', 'The product name is not shown where it is spoken', 'Preces nosaukums nav parādīts tur, kur tas skan']],
  numbers: [['Все числа в анимациях есть в речи ✓', 'Every number on a plaque is in the speech ✓', 'Visi skaitļi animācijās ir runā ✓'], ['В анимации число, которого нет в речи: {numbers}', 'A plaque shows a number nobody said: {numbers}', 'Animācijā ir skaitlis, kura runā nav: {numbers}']],
  demo: [['Есть показ в деле ✓', 'There is a demonstration ✓', 'Ir demonstrējums ✓'], ['Нет показа в деле: жанру он нужен', 'No demonstration: the genre needs one', 'Nav demonstrējuma: žanram tas vajadzīgs']],
  judgeConcrete: [['Оценка ИИ конкретности: {n} из 5 ✓', 'AI rating of concreteness: {n} of 5 ✓', 'MI vērtējums konkrētībai: {n} no 5 ✓'], ['Оценка ИИ конкретности: {n} из 5', 'AI rating of concreteness: {n} of 5', 'MI vērtējums konkrētībai: {n} no 5']],
  sellGenre: [['Жанр продающий ✓', 'A selling genre ✓', 'Pārdodošs žanrs ✓'], ['Жанр не продающий: эта шкала не его цель', 'Not a selling genre: this scale is not its goal', 'Nav pārdodošs žanrs: šī skala nav tā mērķis']],
};

const TIP: Record<string, Row> = {
  'cut-pause': ['Пауза {sec} с на {at}: вырезать?', 'A {sec} s pause at {at}: cut it?', 'Pauze {sec} s pie {at}: izgriezt?'],
  captions: ['Показать титры там, где они спрятаны ({pct}% речи)', 'Show the captions where they are hidden ({pct}% of the speech)', 'Parādīt titrus, kur tie paslēpti ({pct}% runas)'],
  numbers: ['Убрать анимацию с числом, которого нет в речи ({numbers})', 'Remove the plaque with a number nobody said ({numbers})', 'Noņemt animāciju ar skaitli, kura runā nav ({numbers})'],
  'cta-extra': ['Убрать лишний призыв ({n})', 'Remove the extra call to action ({n})', 'Noņemt lieko aicinājumu ({n})'],
  hook: ['Добавить крупную надпись-хук в первые секунды', 'Add a big hook text in the first seconds', 'Pievienot lielu āķa uzrakstu pirmajās sekundēs'],
  'cta-add': ['Добавить один призыв в конце', 'Add one call to action at the end', 'Pievienot vienu aicinājumu beigās'],
  overload: ['Убрать лишние анимации', 'Remove the extra plaques', 'Noņemt liekās animācijas'],
};

export const scoreText = (language: EntryLanguage, key: Key, vars: Record<string, string | number> = {}) => fill(TEXT[key][col[language]], vars, language);
export const scaleName = (language: EntryLanguage, key: MontageScoreKey) => TEXT[key][col[language]];
export const reasonText = (language: EntryLanguage, reason: Reason) => fill(REASON[reason.code][reason.ok ? 0 : 1][col[language]], reason.params, language);
export const tipText = (language: EntryLanguage, tip: Pick<Tip, 'id' | 'params'>) => fill((TIP[tip.id] ?? TIP.overload)[col[language]], tip.params, language);
export const SCORE_TIP_IDS = Object.keys(TIP);
export const SCORE_REASON_CODES = Object.keys(REASON) as ReasonCode[];
