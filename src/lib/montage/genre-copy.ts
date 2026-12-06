import type { EntryLanguage } from './entry-language';
import type { MontageGenre } from './claude/plan';
import type { WhyCode } from './genre-detect';

/**
 * Words of the genre picker (MONTAGE-GENRES §3.20, §4.1) in ru, en and lv: genre names for the chips, one line "what you will get"
 * per genre (shortened from §3 "how it looks"), the honest line about what is not done yet, and the reasons the rules can give.
 * The word "Claude" never appears: the feature is «Автомонтаж», the helper is «ИИ».
 */
type Row = readonly [string, string, string];
const col = { ru: 0, en: 1, lv: 2 } as const;

export const GENRE_NAMES: Record<MontageGenre, Row> = {
  talking_head: ['Разговорный', 'Talking head', 'Runa kamerā'],
  expert_tip: ['Совет эксперта', 'Expert tip', 'Eksperta padoms'],
  listicle: ['Список «N советов»', 'Top-N list', 'Saraksts «N padomi»'],
  myth_truth: ['Миф и правда', 'Myth vs truth', 'Mīts un patiesība'],
  news_reaction: ['Реакция на новость', 'News reaction', 'Reakcija uz ziņu'],
  tutorial: ['Инструкция', 'How-to', 'Pamācība'],
  product_review: ['Обзор товара', 'Product review', 'Preces apskats'],
  before_after: ['До и после', 'Before & after', 'Pirms un pēc'],
  case_result: ['Кейс', 'Case study', 'Gadījuma stāsts'],
  process_asmr: ['Процесс / ASMR', 'Process / ASMR', 'Process / ASMR'],
  comedy_sketch: ['Скетч', 'Comedy sketch', 'Skečs'],
  meme_trend: ['Мем / тренд', 'Meme / trend', 'Mēms / trends'],
  story: ['История', 'Story', 'Stāsts'],
  vlog: ['Влог', 'Vlog', 'Vlogs'],
  ugc_ad: ['Отзыв / реклама', 'UGC ad', 'Atsauksme / reklāma'],
  promo: ['Акция / анонс', 'Promo', 'Akcija / anonss'],
  interview_clip: ['Нарезка интервью', 'Interview clip', 'Intervijas fragments'],
  bts: ['Закулисье', 'Behind the scenes', 'Aizkulises'],
};

/** «Что получится»: one sentence per genre. */
export const GENRE_PREVIEWS: Record<MontageGenre, Row> = {
  talking_head: ['Без пауз и оговорок, крупная надпись в первых секундах, слова титров по одному, лёгкие наезды камеры.', 'No dead air, a big line in the first seconds, captions word by word, gentle push-ins.', 'Bez pauzēm un aizķeršanās, liels uzraksts pirmajās sekundēs, titri pa vārdam, viegli tuvinājumi.'],
  expert_tip: ['Спокойный ритм, термин остаётся целым, карточка «Правило» на главном совете, титры фразами.', 'A calm pace, terms stay whole, a "Rule" card on the main tip, captions by phrase.', 'Mierīgs ritms, termins paliek vesels, kartīte «Noteikums» galvenajam padomam, titri pa frāzēm.'],
  listicle: ['Крупное число в начале, карточка на каждом пункте, счётчик «3/5» вверху, паузы между пунктами сжаты.', 'A big number first, a card for each item, a "3/5" counter on top, tight pauses between items.', 'Liels skaitlis sākumā, kartīte katram punktam, skaitītājs «3/5» augšā, pauzes starp punktiem īsas.'],
  myth_truth: ['Штамп «МИФ», резкая склейка на «но», в конце карточка «Правда» в одну строку.', 'A "MYTH" stamp, a sharp cut on "but", a one-line "Truth" card at the end.', 'Zīmogs «MĪTS», straujš griezums uz «bet», beigās kartīte «Patiesība» vienā rindā.'],
  news_reaction: ['Карточка с сутью новости в первые полсекунды, быстрая речь с пословными титрами, вопрос к зрителю в конце.', 'A card with the news in the first half second, fast speech with word-by-word captions, a question at the end.', 'Kartīte ar ziņas būtību pirmajā pusessekundē, ātra runa ar titriem pa vārdam, jautājums beigās.'],
  tutorial: ['Результат в первом кадре, каждый шаг с номером, ожидание вырезано, подсказки на подложке внизу.', 'The result in the first frame, every step numbered, waiting cut out, hints on a dark strip below.', 'Rezultāts pirmajā kadrā, katrs solis ar numuru, gaidīšana izgriezta, norādes uz joslas apakšā.'],
  product_review: ['Товар в кадре с первой секунды и его точное название, характеристики из речи, цена только если названа.', 'The product in frame from the first second with its exact name, specs from the speech, a price only if spoken.', 'Prece kadrā no pirmās sekundes ar precīzu nosaukumu, raksturlielumi no runas, cena tikai ja nosaukta.'],
  before_after: ['Метки «ДО» и «ПОСЛЕ», процесс сжат склейками, результат держится 2–3 секунды.', '"BEFORE" and "AFTER" labels, the process tightened by cuts, the result held for 2–3 seconds.', 'Atzīmes «PIRMS» un «PĒC», process saīsināts ar griezumiem, rezultāts redzams 2–3 sekundes.'],
  case_result: ['Итог работы в начале, карточки «Задача», «Что сделали», «Итог», в конце приглашение заказать.', 'The finished work first, cards for "Task", "What we did", "Result", an invitation to order at the end.', 'Darba rezultāts sākumā, kartītes «Uzdevums», «Ko darījām», «Rezultāts», beigās aicinājums pasūtīt.'],
  process_asmr: ['Тихий ролик: паузы и звук остаются, почти без надписей, только название процесса и готовая вещь.', 'A quiet clip: pauses and sound stay, almost no text, only the process name and the finished piece.', 'Kluss video: pauzes un skaņa paliek, gandrīz bez uzrakstiem, tikai procesa nosaukums un gatais darbs.'],
  comedy_sketch: ['Реплики встык, пауза перед шуткой сохранена, на самой шутке чистый кадр без надписей, секунда реакции после.', 'Lines back to back, the pause before the joke kept, a clean frame on the punchline, a second of reaction after.', 'Replikas cieši pēc kārtas, pauze pirms joka saglabāta, pašam jokam tīrs kadrs bez uzrakstiem, pēc tam sekunde reakcijai.'],
  meme_trend: ['Короткий ролик с надписью «POV» сверху и ровным ритмом склеек, без «экспертной» графики.', 'A short clip with a "POV" line on top and an even cutting rhythm, no "expert" graphics.', 'Īss video ar uzrakstu «POV» augšā un vienmērīgu griezumu ritmu, bez «ekspertu» grafikas.'],
  story: ['Крючок из напряжённого момента, драматические паузы сохранены, титры с подсветкой слова, мягкий наезд на повороте.', 'A hook from the tense moment, dramatic pauses kept, captions with the spoken word lit, a soft push-in on the turn.', 'Āķis no saspringtā brīža, dramatiskās pauzes saglabātas, titri ar izceltu vārdu, maigs tuvinājums pagrieziena brīdī.'],
  vlog: ['Короткие сцены с метками времени и места сверху, голос фразами внизу, итог дня в конце.', 'Short scenes with time and place labels on top, voice by phrase below, a wrap-up at the end.', 'Īsas ainas ar laika un vietas atzīmēm augšā, balss pa frāzēm apakšā, dienas kopsavilkums beigās.'],
  ugc_ad: ['Хук-проблема с первой секунды, самый быстрый ритм, слова с подсветкой, товар крупно, один ясный призыв.', 'A problem hook from the first second, the fastest pace, highlighted words, the product big, one clear call.', 'Problēmas āķis no pirmās sekundes, visātrākais ritms, izceltie vārdi, prece lielā plānā, viens skaidrs aicinājums.'],
  promo: ['Оффер крупно в первую секунду, цена с прокруткой, срок отдельной плашкой, в конце читаемая карточка с адресом.', 'The offer big in the first second, the price counting up, the deadline on its own card, a clear address card at the end.', 'Piedāvājums lielā burtiem pirmajā sekundē, cena ar ritinājumu, termiņš atsevišķā plāksnē, beigās skaidra adreses kartīte.'],
  interview_clip: ['Главная мысль гостя в начале, короткий вопрос и ответ, титры с подсветкой слова, имя на плашке.', 'The guest\'s main point first, a short question and answer, captions with the spoken word lit, the name on a plate.', 'Viesa galvenā doma sākumā, īss jautājums un atbilde, titri ar izceltu vārdu, vārds uz plāksnes.'],
  bts: ['Тёплые короткие сцены с подписями, голос объясняет, без цен и громких обещаний, человеческий момент в конце.', 'Warm short scenes with small labels, the voice explains, no prices or big promises, a human moment at the end.', 'Siltas īsas ainas ar parakstiem, balss skaidro, bez cenām un skaļiem solījumiem, cilvēcisks brīdis beigās.'],
};

/** What is not done yet, said before the start (§4.1 point 5): which genres are affected. */
export const GENRE_LIMIT_KINDS: Partial<Record<MontageGenre, readonly ('music' | 'reorder')[]>> = {
  listicle: ['reorder'], tutorial: ['reorder'], before_after: ['music', 'reorder'], case_result: ['reorder'], story: ['reorder'], interview_clip: ['reorder'],
  comedy_sketch: ['music'], meme_trend: ['music'], vlog: ['music'], bts: ['music'],
};

type Key = 'looking' | 'likely' | 'ask' | 'askNoSpeech' | 'other' | 'otherLabel' | 'search' | 'empty' | 'why' | 'willGet' | 'wontHave' | 'groupLabel' | 'error' | 'confirm' | 'confirmWait' | 'confirmHint' | 'limitMusic' | 'limitReorder' | 'detected';
const TEXT: Record<Key, Row> = {
  looking: ['Смотрим, что за ролик…', 'Looking at what kind of video this is…', 'Skatāmies, kāds tas ir video…'],
  detected: ['Жанр определён', 'Genre found', 'Žanrs noteikts'],
  likely: ['Похоже на', 'Looks like', 'Izskatās pēc'],
  ask: ['Не уверены. Выберите, что ближе', 'Not sure. Pick what is closest', 'Neesam pārliecināti. Izvēlieties, kas tuvāk'],
  askNoSpeech: ['В ролике почти нет речи, поэтому подходят жанры без слов. Выберите, что ближе', 'There is almost no speech, so only genres that work without words fit. Pick what is closest', 'Video gandrīz nav runas, tāpēc der žanri bez vārdiem. Izvēlieties, kas tuvāk'],
  other: ['Другое', 'Other', 'Cits'],
  otherLabel: ['Другой жанр', 'Another genre', 'Cits žanrs'],
  search: ['Найти жанр', 'Find a genre', 'Meklēt žanru'],
  empty: ['Ничего не найдено', 'Nothing found', 'Nekas nav atrasts'],
  why: ['Почему', 'Why', 'Kāpēc'],
  willGet: ['Что получится', 'What you will get', 'Kas sanāks'],
  wontHave: ['Чего не будет', 'What will not be there', 'Kā nebūs'],
  groupLabel: ['Жанр ролика', 'Video genre', 'Video žanrs'],
  error: ['Не удалось определить жанр сам. Выберите', 'Could not tell the genre. Choose one', 'Neizdevās noteikt žanru. Izvēlieties'],
  confirm: ['Смонтировать', 'Auto edit', 'Samontēt'],
  confirmWait: ['Выберите жанр, чтобы начать', 'Choose a genre to start', 'Izvēlieties žanru, lai sāktu'],
  confirmHint: ['Кредиты спишутся только после вашего подтверждения.', 'Credits are charged only after you confirm.', 'Kredīti tiks norakstīti tikai pēc jūsu apstiprinājuma.'],
  limitMusic: ['Музыку и звуковые эффекты не добавляем: выберите трендовый звук при публикации в Instagram.', 'We do not add music or sound effects: pick a trending sound when you publish on Instagram.', 'Mūziku un skaņas efektus nepievienojam: izvēlieties trenda skaņu, publicējot Instagram.'],
  limitReorder: ['Куски местами не переставляем: ролик идёт в порядке съёмки.', 'We do not reorder the parts: the clip keeps the order it was filmed in.', 'Daļas nepārkārtojam: video paliek uzņemšanas secībā.'],
};
const WHY: Record<WhyCode, Row> = {
  noSpeech: ['в ролике почти нет речи', 'there is almost no speech', 'video gandrīz nav runas'],
  list: ['вы называете число и перечисляете пункты', 'you name a number and go through items', 'jūs nosaucat skaitli un uzskaitāt punktus'],
  price: ['звучат цена или адрес сайта', 'a price or a website is mentioned', 'tiek minēta cena vai vietnes adrese'],
  static: ['один человек говорит в камеру, кадр почти не меняется', 'one person talks to the camera, the shot barely changes', 'viens cilvēks runā kamerā, kadrs gandrīz nemainās'],
  dialog: ['похоже на реплики нескольких людей', 'it sounds like several people talking', 'izklausās pēc vairāku cilvēku replikām'],
  product: ['звучит название вашего товара', 'one of your products is named', 'tiek nosaukta jūsu prece'],
  longLandscape: ['длинная горизонтальная запись разговора', 'a long landscape recording of a conversation', 'gara horizontāla sarunas ieraksts'],
  request: ['так написано в ваших пожеланиях', 'your request says so', 'tā rakstīts jūsu vēlmēs'],
  lexicon: ['характерные слова в речи', 'typical words in the speech', 'raksturīgi vārdi runā'],
  fastCuts: ['кадры часто сменяются', 'the picture changes often', 'kadri bieži mainās'],
  default: ['ролик больше всего похож на этот жанр', 'the video is closest to this genre', 'video visvairāk atgādina šo žanru'],
};

export const genreName = (language: EntryLanguage, genre: MontageGenre) => GENRE_NAMES[genre][col[language]];
export const genrePreview = (language: EntryLanguage, genre: MontageGenre) => GENRE_PREVIEWS[genre][col[language]];
export const genreText = (language: EntryLanguage, key: Key) => TEXT[key][col[language]];
export const genreWhy = (language: EntryLanguage, code: WhyCode | undefined) => WHY[code ?? 'default'][col[language]];
/** The honest «what will not be there» line for a genre; empty when nothing the genre needs is missing. */
export function genreLimits(language: EntryLanguage, genre: MontageGenre): string {
  return (GENRE_LIMIT_KINDS[genre] ?? []).map(kind => genreText(language, kind === 'music' ? 'limitMusic' : 'limitReorder')).join(' ');
}
