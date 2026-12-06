import type { EntryLanguage } from './entry-language';
import { MONTAGE_GENRES, type MontageGenre } from './claude/plan';

/**
 * MONTAGE-GENRES MG7: what to FILM for each genre, so the montage has something to work with. Three short tips per genre in ru, en and lv,
 * taken from the genre cards of §3 (structure, typical mistakes). The card also shows «what you will get» (genre-copy.ts) and the honest limits.
 * Tips talk about the shooting, not about the editor. No numbers are promised, no tip asks for a purchase or a price that was not given.
 */
type Row = readonly [string, string, string];
const col = { ru: 0, en: 1, lv: 2 } as const;

export const SHOOT_TIPS: Record<MontageGenre, readonly [Row, Row, Row]> = {
  talking_head: [
    ['Скажите главную мысль в первой же фразе, без разгона: «Сегодня о…»', 'Say the main point in the very first sentence, no warm-up', 'Pasakiet galveno domu jau pirmajā teikumā, bez iesildīšanās'],
    ['Снимайте крупно, лицо в центре, свет спереди, камера не двигается', 'Film close, face in the center, light from the front, a steady camera', 'Filmējiet tuvplānā, seja centrā, gaisma no priekšas, kamera nekustas'],
    ['Закончите вопросом зрителю: он сам напишет ответ в комментариях', 'End with a question to the viewer so they answer in the comments', 'Beidziet ar jautājumu skatītājam, lai viņš atbild komentāros'],
  ],
  expert_tip: [
    ['Начните с проблемы или ошибки, которую делает большинство', 'Start with the problem, or the mistake most people make', 'Sāciet ar problēmu vai kļūdu, ko dara vairums'],
    ['Назовите термин и сразу объясните его одной фразой', 'Name the term and explain it in one sentence right away', 'Nosauciet terminu un uzreiz izskaidrojiet to vienā teikumā'],
    ['Дайте один совет из 1–3 шагов и в конце попросите сохранить ролик', 'Give one tip of one to three steps and end by asking to save the video', 'Dodiet vienu padomu no 1–3 soļiem un beigās lūdziet saglabāt video'],
  ],
  listicle: [
    ['Назовите число в первой фразе: «Три ошибки, которые…»', 'Name the number in the first sentence: "Three mistakes that..."', 'Nosauciet skaitli pirmajā teikumā: «Trīs kļūdas, kas…»'],
    ['Говорите пункты по порядку и называйте номер вслух: «Первое… второе…»', 'Go through the items in order and say each number aloud: "First... second..."', 'Runājiet punktus pēc kārtas un nosauciet numuru skaļi: «Pirmais… otrais…»'],
    ['Не больше семи пунктов, самый сильный держите напоследок', 'No more than seven items, keep the strongest for last', 'Ne vairāk kā septiņi punkti, spēcīgāko atstājiet beigām'],
  ],
  myth_truth: [
    ['Произнесите миф так, чтобы он звучал как правда, и сделайте паузу', 'Say the myth so that it sounds true, then pause', 'Izsakiet mītu tā, lai tas skan kā patiesība, un pauzējiet'],
    ['Переход «но на самом деле…» скажите с другой интонацией', 'Say the turn "but actually..." in a different tone', 'Pagriezienu «bet patiesībā…» sakiet citā intonācijā'],
    ['Закончите правдой одной короткой фразой, которую легко запомнить', 'End with the truth in one short sentence that is easy to remember', 'Beidziet ar patiesību vienā īsā teikumā, ko viegli atcerēties'],
  ],
  news_reaction: [
    ['В первой фразе скажите, что случилось, одной строкой и только факты', 'In the first sentence say what happened in one line, facts only', 'Pirmajā teikumā pasakiet, kas notika, vienā rindā un tikai faktus'],
    ['Объясните, почему это касается зрителя, и отделите мнение от факта', 'Explain why it matters to the viewer and keep opinion apart from fact', 'Izskaidrojiet, kāpēc tas skar skatītāju, un nošķiriet viedokli no fakta'],
    ['Не называйте даты и числа, в которых не уверены: на экран попадёт то, что сказано', 'Do not name dates or numbers you are unsure of: what you say is what reaches the screen', 'Nenosauciet datumus un skaitļus, par kuriem neesat pārliecināts: ekrānā nonāk tas, kas pateikts'],
  ],
  tutorial: [
    ['Сначала покажите готовый результат, потом объясняйте, как к нему прийти', 'Show the finished result first, then explain how to get there', 'Vispirms parādiet gatavo rezultātu, tad skaidrojiet, kā to panākt'],
    ['Называйте шаги вслух по номерам и снимайте руки и действие крупно', 'Say the steps aloud by number and film the hands and the action close up', 'Nosauciet soļus skaļi pēc numuriem un filmējiet rokas un darbību tuvplānā'],
    ['Не вырезайте себя «в тишине»: ожидание уберёт монтаж, а действие останется', 'Do not stop filming during waits: the edit removes the waiting and keeps the action', 'Neapstādiniet filmēšanu gaidīšanas brīžos: montāža izņems gaidīšanu un atstās darbību'],
  ],
  product_review: [
    ['Держите товар в кадре с первой секунды и назовите его точное название', 'Keep the product in frame from the first second and say its exact name', 'Turiet preci kadrā no pirmās sekundes un nosauciet tās precīzo nosaukumu'],
    ['Назовите 2–4 характеристики и сразу скажите, что они дают покупателю', 'Name two to four features and say right away what each gives the buyer', 'Nosauciet 2–4 īpašības un uzreiz pasakiet, ko tās dod pircējam'],
    ['Цену называйте только если она точная; закончите словами, как заказать', 'Say the price only if it is exact, and end with how to order', 'Cenu nosauciet tikai tad, ja tā ir precīza; beigās pasakiet, kā pasūtīt'],
  ],
  before_after: [
    ['Снимайте «до» и «после» с одной точки и при одном свете, иначе разницу не заметят', 'Shoot before and after from the same spot and in the same light, or the difference is lost', 'Filmējiet «pirms» un «pēc» no vienas vietas un ar vienādu gaismu, citādi atšķirību nepamanīs'],
    ['Отдельно снимите короткий процесс: он сожмётся в несколько секунд', 'Film the process separately in short takes: it gets squeezed into seconds', 'Atsevišķi nofilmējiet īsu procesu: tas tiks saspiests dažās sekundēs'],
    ['Дайте результату побыть в кадре 2–3 секунды, ничего не говоря', 'Let the result stay in frame for two or three seconds without talking', 'Ļaujiet rezultātam pabūt kadrā 2–3 sekundes, neko nesakot'],
  ],
  case_result: [
    ['Снимите готовый результат крупно: он пойдёт в начало ролика', 'Film the finished result close up: it goes to the start of the video', 'Nofilmējiet gatavo rezultātu tuvplānā: tas nonāks video sākumā'],
    ['Расскажите коротко: какая была задача, что сделали, что получилось', 'Tell it briefly: what the task was, what was done, what came out', 'Pastāstiet īsi: kāds bija uzdevums, ko izdarījāt, kas sanāca'],
    ['Называйте только точные факты и числа, без округлений «для красоты»', 'Name only exact facts and numbers, no rounding up for effect', 'Nosauciet tikai precīzus faktus un skaitļus, bez noapaļošanas «skaistumam»'],
  ],
  process_asmr: [
    ['Снимите самый «вкусный» момент или звук: он станет началом ролика', 'Film the most satisfying moment or sound: it becomes the start of the video', 'Nofilmējiet «gardāko» brīdi vai skaņu: tas kļūs par video sākumu'],
    ['Пишите звук рядом с процессом: скрип, шорох, стук, без музыки и без речи', 'Record the sound close to the process: scrape, rustle, tap, with no music and no talking', 'Ierakstiet skaņu tuvu procesam: čīkstēšanu, čaukstēšanu, klaudzēšanu, bez mūzikas un runas'],
    ['Держите руки и материал в кадре стабильно, каждый этап 4–8 секунд, в конце готовая вещь', 'Keep hands and material steady in frame, each stage four to eight seconds, the finished piece at the end', 'Turiet rokas un materiālu kadrā stabili, katrs posms 4–8 sekundes, beigās gatais darbs'],
  ],
  comedy_sketch: [
    ['Снимите ситуацию в первую секунду: «Когда клиент говорит…»', 'Set up the situation in the first second: "When the client says..."', 'Parādiet situāciju pirmajā sekundē: «Kad klients saka…»'],
    ['Перед шуткой сделайте паузу: она должна остаться в ролике', 'Pause before the punchline: that pause stays in the video', 'Pirms joka pauzējiet: pauzei jāpaliek video'],
    ['После шутки подержите реакцию ещё секунду и не обрывайте кадр', 'Hold the reaction for another second after the joke and do not cut the shot short', 'Pēc joka turiet reakciju vēl sekundi un nepārtrauciet kadru'],
  ],
  meme_trend: [
    ['Возьмите знакомый формат: «POV», «никто: / я:» или другой понятный шаблон', 'Pick a familiar format: "POV", "nobody: / me:" or another clear template', 'Izvēlieties pazīstamu formātu: «POV», «neviens: / es:» vai citu skaidru šablonu'],
    ['Держите ролик короче 15 секунд: одна идея, без объяснений', 'Keep it under 15 seconds: one idea, no explaining', 'Turiet video īsāku par 15 sekundēm: viena ideja, bez skaidrojumiem'],
    ['Снимайте смену кадров под ритм: каждый кадр должен читаться за секунду', 'Shoot the changes of shot to a rhythm: every shot must read within a second', 'Filmējiet kadru maiņu pēc ritma: katram kadram jābūt uztveramam sekundē'],
  ],
  story: [
    ['Начните с самого напряжённого момента или итога одной фразой', 'Open with the most tense moment, or the outcome in one sentence', 'Sāciet ar spriegāko brīdi vai iznākumu vienā teikumā'],
    ['Рассказывайте спокойно и делайте паузы перед поворотом: они остаются', 'Tell it calmly and pause before the turn: the pauses stay', 'Stāstiet mierīgi un pauzējiet pirms pagrieziena: pauzes paliek'],
    ['Закончите выводом и вопросом «а у вас было так же?»', 'End with the takeaway and the question "has this happened to you?"', 'Beidziet ar secinājumu un jautājumu «vai jums bijis tāpat?»'],
  ],
  vlog: [
    ['Снимайте короткие сцены по 2–3 секунды в разных местах и в разное время', 'Film short scenes of two or three seconds in different places and at different times', 'Filmējiet īsas ainas pa 2–3 sekundēm dažādās vietās un dažādā laikā'],
    ['Скажите вслух, где вы и что делаете: подписи времени и места возьмутся из слов', 'Say aloud where you are and what you are doing: the time and place labels come from your words', 'Pasakiet skaļi, kur esat un ko darāt: laika un vietas paraksti tiks ņemti no vārdiem'],
    ['В конце снимите итог дня: что получилось или что запомнилось', 'End with the wrap-up of the day: what worked or what you remember', 'Beigās nofilmējiet dienas kopsavilkumu: kas izdevās vai ko atcerējāties'],
  ],
  ugc_ad: [
    ['Откройте проблемой или неожиданным утверждением в первые полторы секунды', 'Open with the problem or a surprising statement in the first second and a half', 'Atveriet ar problēmu vai negaidītu apgalvojumu pirmajās pusotrās sekundēs'],
    ['Покажите товар в деле, крупно: как вы им пользуетесь, а не просто в руках', 'Show the product in use, close up: how you actually use it, not just held in hand', 'Parādiet preci darbībā, tuvplānā: kā jūs to lietojat, nevis tikai rokā'],
    ['Один призыв в конце. Цены и скидки называйте только настоящие', 'One call to action at the end. Name only real prices and discounts', 'Viens aicinājums beigās. Nosauciet tikai īstas cenas un atlaides'],
  ],
  promo: [
    ['Скажите оффер в первой секунде: что и на каких условиях', 'Say the offer in the first second: what, and on what terms', 'Pasakiet piedāvājumu pirmajā sekundē: ko un uz kādiem noteikumiem'],
    ['Назовите срок или условие отдельной фразой, только если он есть на самом деле', 'Give the deadline or condition in a separate sentence, only if it is real', 'Nosauciet termiņu vai nosacījumu atsevišķā teikumā, tikai ja tas ir īsts'],
    ['В конце скажите, где купить: адрес, сайт или «напишите нам». Не закрывайте руками адрес в кадре', 'End by saying where to buy: address, website or "message us". Do not cover an address in frame with your hands', 'Beigās pasakiet, kur pirkt: adrese, vietne vai «rakstiet mums». Neaizsedziet adresi kadrā ar rokām'],
  ],
  interview_clip: [
    ['Снимайте обоих собеседников так, чтобы лица и голос были хорошо слышны и видны', 'Film both speakers so that faces and voices are clearly seen and heard', 'Filmējiet abus sarunu biedrus tā, lai sejas un balsis būtu labi redzamas un dzirdamas'],
    ['Задавайте короткие вопросы: ответ гостя и есть ролик', 'Ask short questions: the guest\'s answer is the video', 'Uzdodiet īsus jautājumus: viesa atbilde ir video'],
    ['Просите гостя повторить главную мысль одной фразой: из неё выйдет начало ролика', 'Ask the guest to repeat the main point in one sentence: it becomes the opening', 'Palūdziet viesim atkārtot galveno domu vienā teikumā: no tās veidosies sākums'],
  ],
  bts: [
    ['Покажите, как на самом деле делается ваше дело: 3–5 коротких сцен по 2–4 секунды', 'Show how your work is really done: three to five short scenes of two to four seconds', 'Parādiet, kā patiesībā top jūsu darbs: 3–5 īsas ainas pa 2–4 sekundēm'],
    ['Поясняйте голосом, что происходит в кадре, простыми словами', 'Explain in your own voice what is happening in frame, in plain words', 'Paskaidrojiet ar balsi, kas notiek kadrā, vienkāršiem vārdiem'],
    ['Оставьте в конце живой момент: улыбку команды или шутку', 'Keep a human moment for the end: the team\'s smile or a joke', 'Beigām atstājiet dzīvu brīdi: komandas smaidu vai joku'],
  ],
};

export const shootTips = (language: EntryLanguage, genre: MontageGenre): string[] => SHOOT_TIPS[genre].map(row => row[col[language]]);

type Key = 'title' | 'toggle' | 'filmTitle' | 'pickLabel' | 'browse' | 'openEditor' | 'looksLike' | 'fromIdea' | 'close';
const TEXT: Record<Key, Row> = {
  title: ['Жанры Автомонтажа', 'Auto edit genres', 'Automontāžas žanri'],
  toggle: ['Что снять для каждого жанра', 'What to film for each genre', 'Ko filmēt katram žanram'],
  filmTitle: ['Что снять', 'What to film', 'Ko filmēt'],
  pickLabel: ['Жанр', 'Genre', 'Žanrs'],
  browse: ['Выберите жанр, чтобы увидеть, как он выглядит и что снять', 'Pick a genre to see how it looks and what to film', 'Izvēlieties žanru, lai redzētu, kā tas izskatās un ko filmēt'],
  openEditor: ['Смонтировать снятое', 'Edit what I filmed', 'Samontēt nofilmēto'],
  looksLike: ['Как выглядит на выходе', 'How it looks in the end', 'Kā tas izskatās rezultātā'],
  fromIdea: ['Жанр выбран по идее. Загрузите видео, ничего больше не нужно.', 'The genre was picked from the idea. Upload the video, nothing else is needed.', 'Žanrs izvēlēts pēc idejas. Augšupielādējiet video, nekas vairāk nav vajadzīgs.'],
  close: ['Свернуть', 'Collapse', 'Sakļaut'],
};
export const guideText = (language: EntryLanguage, key: Key) => TEXT[key][col[language]];

/** The hook type of an idea (Idea Engine taxonomy) → the montage genre that fits the video filmed for it. A guess the client confirms with one tap, never a lock. */
const GENRE_OF_HOOK: Record<string, MontageGenre> = {
  choice_ab: 'talking_head', mistake_n1: 'listicle', unpopular_opinion: 'expert_tip', myth_vs_truth: 'myth_truth', number_surprise: 'listicle', mini_story: 'story',
  how_to_fast: 'tutorial', before_after: 'before_after', question_pain: 'talking_head', behind_scenes: 'bts', checklist: 'listicle', comparison_price: 'product_review',
};
export const genreForHook = (hookType: string | null | undefined): MontageGenre => (hookType && GENRE_OF_HOOK[hookType]) || 'talking_head';
export const isMontageGenre = (value: unknown): value is MontageGenre => typeof value === 'string' && (MONTAGE_GENRES as readonly string[]).includes(value);
/** The link from a Reels idea into the montage with the genre already chosen (the montage page validates `genre` again). */
export const montageEntryHref = (workspaceSlug: string, brandSlug: string | undefined, genre: MontageGenre) =>
  `/w/${encodeURIComponent(workspaceSlug)}/create/montage?${brandSlug ? `brand=${encodeURIComponent(brandSlug)}&` : ''}genre=${genre}`;
