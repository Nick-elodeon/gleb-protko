import type { EntryLanguage } from './entry-language';
import { MONTAGE_GENRES, type MontageGenre } from './claude/plan';
import { genreName } from './genre-copy';

/**
 * Text of the «Монтажи» tab of the idea board (MONTAGE-GENRES MG5), ru / en / lv. «ИИ» and «Автомонтаж», never the model's name.
 * Everything here is a fact about the client's own published montages; nothing is invented. Metrics we cannot read yet are said so.
 */
type Row = readonly [string, string, string];
const col = { ru: 0, en: 1, lv: 2 } as const;
const TEXT = {
  tab: ['Монтажи', 'Montages', 'Montāžas'],
  tabIdeas: ['Идеи', 'Ideas', 'Idejas'],
  tabs: ['Разделы табло', 'Scoreboard sections', 'Tablo sadaļas'],
  intro: ['Ролики после Автомонтажа, которые вы опубликовали. Мы сами находим ролик в вашем Instagram и спрашиваем одним касанием. Сравниваем только ваши ролики между собой.', 'Videos you published after Auto-montage. We find the video in your Instagram ourselves and ask with one tap. Only your own videos are compared with each other.', 'Video, ko publicējāt pēc automontāžas. Mēs paši atrodam video jūsu Instagram un jautājam ar vienu pieskārienu. Salīdzinām tikai jūsu video savā starpā.'],
  loading: ['Читаем ваши ролики', 'Reading your videos', 'Lasām jūsu video'],
  loadingHint: ['Это быстро: берём уже сохранённые замеры.', 'This is quick: we use measurements that are already saved.', 'Tas ir ātri: izmantojam jau saglabātos mērījumus.'],
  stages: ['Загрузка вкладки «Монтажи»', 'Loading the Montages tab', 'Cilnes «Montāžas» ielāde'],
  stageRead: ['Читаем замеры', 'Reading measurements', 'Lasām mērījumus'],
  stageMatch: ['Ищем ваши ролики', 'Looking for your videos', 'Meklējam jūsu video'],
  error: ['Не удалось загрузить вкладку.', 'The tab could not be loaded.', 'Neizdevās ielādēt cilni.'],
  retry: ['Повторить', 'Try again', 'Mēģināt vēlreiz'],
  empty: ['Пока пусто. Смонтируйте ролик в «Автомонтаже», сохраните и опубликуйте его в Instagram: мы найдём его и спросим «Это ваш ролик?».', 'Nothing yet. Make a video in Auto-montage, save it and publish it to Instagram: we will find it and ask «Is this your video?».', 'Pagaidām tukšs. Samontējiet video automontāžā, saglabājiet un publicējiet Instagram: mēs to atradīsim un pajautāsim «Vai tas ir jūsu video?».'],
  ask: ['Это ваш ролик после Автомонтажа?', 'Is this your video after Auto-montage?', 'Vai šis ir jūsu video pēc automontāžas?'],
  askMeta: ['{genre} · опубликован {when}', '{genre} · published {when}', '{genre} · publicēts {when}'],
  yes: ['Да', 'Yes', 'Jā'],
  no: ['Нет', 'No', 'Nē'],
  saving: ['Сохраняем…', 'Saving…', 'Saglabājam…'],
  openPost: ['Открыть в Instagram', 'Open in Instagram', 'Atvērt Instagram'],
  thumbAlt: ['Миниатюра ролика из вашего Instagram', 'Thumbnail of the video from your Instagram', 'Video sīktēls no jūsu Instagram'],
  noThumb: ['Миниатюра недоступна', 'Thumbnail unavailable', 'Sīktēls nav pieejams'],
  linkedYes: ['Связали. Результаты появятся через 2 дня и через 7 дней после публикации.', 'Linked. Results appear 2 and 7 days after publishing.', 'Sasaistīts. Rezultāti parādīsies 2 un 7 dienas pēc publicēšanas.'],
  linkedNo: ['Хорошо, этот ролик больше не предлагаем.', 'OK, we will not suggest this video again.', 'Labi, šo video vairs nepiedāvāsim.'],
  stale: ['Предложение уже изменилось. Обновите вкладку.', 'The suggestion has changed. Refresh the tab.', 'Piedāvājums ir mainījies. Atsvaidziniet cilni.'],
  failed: ['Не удалось сохранить. Повторите.', 'Could not save. Try again.', 'Neizdevās saglabāt. Mēģiniet vēlreiz.'],
  linkedTitle: ['Опубликованные и измеренные', 'Published and measured', 'Publicētie un izmērītie'],
  linkedNone: ['Связанных роликов пока нет.', 'No linked videos yet.', 'Sasaistītu video vēl nav.'],
  metrics: ['лайки: {likes}, комментарии: {comments}', 'likes: {likes}, comments: {comments}', 'patīk: {likes}, komentāri: {comments}'],
  noData: ['нет данных', 'no data', 'nav datu'],
  early: ['ранний срез', 'early check', 'agrīnais mērījums'],
  final: ['итог', 'final', 'galarezultāts'],
  notMeasured: ['ещё не измерен', 'not measured yet', 'vēl nav izmērīts'],
  waiting: ['Ждут публикации: {n}. Как только вы опубликуете ролик, мы его найдём.', 'Waiting to be published: {n}. As soon as you publish a video we will find it.', 'Gaida publicēšanu: {n}. Tiklīdz publicēsiet video, mēs to atradīsim.'],
  viewsLocked: ['Просмотры и досмотр откроются после доступа к статистике: сейчас мы читаем только лайки и комментарии.', 'Views and watch time unlock once statistics access is connected: for now we read only likes and comments.', 'Skatījumi un noskatīšanās atvērsies pēc statistikas pieejas: pašlaik lasām tikai patīk un komentārus.'],
  dataTitle: ['Свои данные для оценок', 'Your own data for the scores', 'Jūsu dati vērtējumiem'],
  dataFew: ['Измерено роликов: {n} из 3. После трёх шкалы «Сила хука» и «Продающая сила» перестанут быть оценкой ИИ и сдвинутся вашими результатами.', 'Videos measured: {n} of 3. After three, «Hook strength» and «Selling power» stop being an AI estimate and move with your own results.', 'Izmērīti video: {n} no 3. Pēc trim «Āķa spēks» un «Pārdošanas spēks» vairs nebūs MI vērtējums un pārvietosies ar jūsu rezultātiem.'],
  dataOk: ['Измерено роликов: {n}. «Сила хука» и «Продающая сила» считаются по вашим роликам, «Темп и удержание» откроется после доступа к статистике просмотров.', 'Videos measured: {n}. «Hook strength» and «Selling power» use your own videos; «Pace and retention» unlocks once view statistics are connected.', 'Izmērīti video: {n}. «Āķa spēks» un «Pārdošanas spēks» tiek rēķināti pēc jūsu video; «Temps un noturēšana» atvērsies pēc skatījumu statistikas pieejas.'],
  leaderTitle: ['Что у вас лучше всего зашло', 'What worked best for you', 'Kas jums nostrādāja vislabāk'],
  leaderLine: ['У вас лучше всего зашёл: {parts}', 'What worked best for you: {parts}', 'Jums vislabāk nostrādāja: {parts}'],
  leaderNone: ['Лидер появится, когда у вас будет 3 измеренных ролика и один из них заметно выше обычного.', 'A leader appears once you have 3 measured videos and one is clearly above your usual.', 'Līderis parādīsies, kad būs 3 izmērīti video un viens būs ievērojami virs ierastā.'],
  leaderMemory: ['Эти признаки (не содержание) попадают в память ИИ, когда он монтирует новое видео.', 'These features (not the content) go into the AI memory when it edits a new video.', 'Šīs pazīmes (nevis saturs) nonāk MI atmiņā, montējot jaunu video.'],
  hook_question: ['хук-вопрос', 'question hook', 'jautājuma āķis'], hook_number: ['хук-число', 'number hook', 'skaitļa āķis'], hook_mistake: ['хук «ошибка»', 'mistake hook', 'āķis «kļūda»'],
  hook_result_first: ['сначала результат', 'result first', 'vispirms rezultāts'], hook_conflict: ['хук-конфликт', 'conflict hook', 'konflikta āķis'], hook_pov: ['хук POV', 'POV hook', 'POV āķis'],
  hook_promise: ['хук-обещание', 'promise hook', 'solījuma āķis'], hook_myth: ['хук «миф»', 'myth hook', 'āķis «mīts»'], hook_story_peak: ['с пика истории', 'story peak', 'no stāsta kulminācijas'], hook_product_reveal: ['показ товара', 'product reveal', 'preces parādīšana'],
  cap_word: ['титры по слову', 'word-by-word captions', 'titri pa vārdam'], cap_phrase: ['титры фразами', 'phrase captions', 'titri frāzēm'], cap_karaoke: ['титры-караоке', 'karaoke captions', 'karaoke titri'], cap_block: ['титры блоком', 'block captions', 'titri blokā'],
  pace_fast: ['быстрый темп', 'fast pace', 'ātrs temps'], pace_medium: ['средний темп', 'medium pace', 'vidējs temps'], pace_calm: ['спокойный темп', 'calm pace', 'mierīgs temps'],
  animations: ['анимаций: {n}', 'plaques: {n}', 'animāciju: {n}'], length: ['{n} с', '{n} s', '{n} s'],
} satisfies Record<string, Row>;
export type MontageBoardKey = keyof typeof TEXT;
export const montageBoardText = (language: EntryLanguage, key: MontageBoardKey, vars: Record<string, string | number> = {}) =>
  Object.entries(vars).reduce((out, [name, value]) => out.replaceAll(`{${name}}`, String(value)), TEXT[key][col[language]] as string);

const isGenre = (value: unknown): value is MontageGenre => typeof value === 'string' && (MONTAGE_GENRES as readonly string[]).includes(value);
export const montageGenreLabel = (language: EntryLanguage, genre: string) => isGenre(genre) ? genreName(language, genre) : '—';
/** «Совет эксперта, хук-число, титры по слову, быстрый темп, анимаций: 3, 24 с»: built only from the enum words and numbers of a leader's reasons. */
export function leaderParts(language: EntryLanguage, reasons: Record<string, string | number>): string[] {
  const parts: string[] = [];
  const key = (prefix: string, value: unknown) => typeof value === 'string' && `${prefix}_${value}` in TEXT ? montageBoardText(language, `${prefix}_${value}` as MontageBoardKey) : null;
  if (typeof reasons.genre === 'string' && isGenre(reasons.genre)) parts.push(genreName(language, reasons.genre));
  const hook = key('hook', reasons.hook); if (hook) parts.push(hook);
  const caps = key('cap', reasons.captions); if (caps) parts.push(caps);
  const pace = key('pace', reasons.pace); if (pace) parts.push(pace);
  if (typeof reasons.animations === 'number') parts.push(montageBoardText(language, 'animations', { n: Math.round(reasons.animations) }));
  if (typeof reasons.lengthSec === 'number') parts.push(montageBoardText(language, 'length', { n: Math.round(reasons.lengthSec) }));
  return parts;
}
export const leaderLine = (language: EntryLanguage, reasons: Record<string, string | number>) => montageBoardText(language, 'leaderLine', { parts: leaderParts(language, reasons).join(', ') });
