import type { EntryLanguage } from './entry-language';
import type { ReferenceReport, ReferenceSkeleton, ReferenceTrait } from './reference-skeleton';

// MONTAGE-GENRES MG6: client copy for «montage by example» (ru / en / lv). The work is called «Автомонтаж» / «Auto edit» / «Automontāža», never the model's name.
type Row = readonly [string, string, string];
const col = { ru: 0, en: 1, lv: 2 } as const;
const TEXT = {
  title: ['Есть пример, как надо?', 'Have an example of how it should look?', 'Vai ir piemērs, kā vajag?'],
  hint: ['Необязательно. Загрузите ролик-образец: мы возьмём только ритм и вид титров. Его кадры, слова, звук и логотипы в ваш ролик не попадут.', 'Optional. Add an example video: we take only its pace and caption look. Its footage, words, sound and logos never reach your video.', 'Nav obligāti. Pievienojiet paraugu: ņemsim tikai ritmu un titru izskatu. Tā kadri, vārdi, skaņa un logotipi jūsu video netiks izmantoti.'],
  rights: ['У меня есть право просматривать этот файл; мы возьмём только ритм и структуру', 'I am allowed to view this file; only the pace and structure are taken', 'Man ir tiesības skatīties šo failu; tiks ņemts tikai ritms un struktūra'],
  drop: ['Перетащите файл образца или выберите его', 'Drop the example file or choose it', 'Ievelciet parauga failu vai izvēlieties to'],
  dropTouch: ['Выберите файл образца', 'Choose the example file', 'Izvēlieties parauga failu'],
  stays: ['Видео остаётся у вас; для разбора мы отправляем до 6 стоп-кадров на анализ и не храним их.', 'The video stays with you; to read it we send up to 6 still frames for analysis and do not store them.', 'Video paliek pie jums; analīzei mēs nosūtām līdz 6 kadriem un neglabājam tos.'],
  needRights: ['Отметьте право просмотра выше: анализ начнётся сразу.', 'Tick the permission above: the analysis starts right away.', 'Atzīmējiet atļauju augstāk: analīze sāksies uzreiz.'],
  reading: ['Читаем образец…', 'Reading the example…', 'Lasām paraugu…'],
  cancel: ['Отмена', 'Cancel', 'Atcelt'],
  similarityKind: ['сравнение структуры', 'structure comparison', 'struktūras salīdzinājums'],
  listening: ['Читаем образец…', 'Reading the example…', 'Lasām paraugu…'],
  looking: ['Смотрим, как выглядят титры и хук…', 'Looking at the captions and the hook…', 'Skatāmies titrus un ievadu…'],
  ready: ['Образец прочитан', 'Example read', 'Paraugs nolasīts'],
  remove: ['Убрать образец', 'Remove the example', 'Noņemt paraugu'],
  link: ['Ссылки на чужие ролики мы не открываем и не скачиваем: так нельзя ни по правилам площадок, ни по авторскому праву. Загрузите файл с образцом.', 'We do not open or download links to other people’s videos: platform rules and copyright do not allow it. Upload the example as a file.', 'Mēs neatveram un nelejupielādējam saites uz citu video: platformu noteikumi un autortiesības to neļauj. Augšupielādējiet paraugu kā failu.'],
  notVideo: ['Нужен видеофайл.', 'A video file is needed.', 'Vajadzīgs video fails.'],
  tooLong: ['Образец длиннее 3 минут. Возьмите короткий ролик.', 'The example is longer than 3 minutes. Use a short video.', 'Paraugs ir garāks par 3 minūtēm. Izmantojiet īsu video.'],
  failed: ['Не удалось прочитать образец. Попробуйте другой файл.', 'Could not read the example. Try another file.', 'Neizdevās nolasīt paraugu. Mēģiniet citu failu.'],
  partial: ['Вид титров образца определить не удалось: возьмём только ритм.', 'The caption look could not be read: only the pace is used.', 'Titru izskatu noteikt neizdevās: ņemsim tikai ritmu.'],
  noSpeech: ['Речь образца не распознана: темп речи не учитываем.', 'The speech of the example was not recognised: speech pace is not used.', 'Parauga runa netika atpazīta: runas tempu neņemam vērā.'],
  summary: ['Образец', 'Example', 'Paraugs'],
  appliedTitle: ['Что взято из образца', 'What was taken from the example', 'Kas ņemts no parauga'],
  similarity: ['Похожесть на образец', 'Likeness to the example', 'Līdzība paraugam'],
  similarityNote: ['Сравниваем только структуру: темп, вид титров, тип хука. Это не оценка качества.', 'Only structure is compared: pace, caption look, hook type. It is not a quality score.', 'Salīdzinām tikai struktūru: ritmu, titru izskatu, ievada veidu. Tas nav kvalitātes vērtējums.'],
  bandTop: ['сверху', 'at the top', 'augšā'], bandMiddle: ['по центру', 'in the middle', 'vidū'], bandLower: ['снизу', 'at the bottom', 'apakšā'],
} satisfies Record<string, Row>;
export type ReferenceKey = keyof typeof TEXT;
export const referenceText = (language: EntryLanguage, key: ReferenceKey) => TEXT[key][col[language]];

const LOOK_NAME: Record<string, Row> = {
  word: ['по слову', 'word by word', 'pa vārdam'], phrase: ['фразами', 'by phrase', 'frāzēm'], karaoke: ['с подсветкой слова', 'with the spoken word lit', 'ar izgaismotu vārdu'], block: ['на плашке', 'on a box', 'uz plāksnes'],
};
const KIND_NAME: Record<string, Row> = {
  text_on_screen: ['надпись на экране', 'on-screen text', 'uzraksts ekrānā'], question: ['вопрос', 'a question', 'jautājums'], number: ['число', 'a number', 'skaitlis'],
  action: ['действие в кадре', 'action in frame', 'darbība kadrā'], reaction: ['реакция', 'a reaction', 'reakcija'], result_first: ['результат вперёд', 'result first', 'rezultāts pirmais'],
};
const NOT_AVAILABLE: Record<string, Row> = { music: ['музыка', 'music', 'mūzika'], broll: ['перебивки', 'b-roll inserts', 'ieliktņi'], speed: ['ускорение', 'speed ramps', 'ātruma maiņa'], split: ['разделённый экран', 'split screen', 'sadalīts ekrāns'], reorder: ['перестановка сцен', 'reordered scenes', 'ainu pārkārtošana'] };

/** One line per trait of the example, each saying honestly whether it was applied (from the plan as it is now). */
export function traitLine(language: EntryLanguage, trait: ReferenceTrait): string {
  const i = col[language]; const p = trait.params; const s = trait.status;
  switch (trait.key) {
    case 'pace': {
      if (p.single) return [`Темп: у образца склеек нет — один план; у вашего ролика ${p.got} визуальных событий в минуту (склейки, плашки, зумы). Сравнить ритм нечем`, `Pace: the example has no cuts, it is one shot; yours has ${p.got} visual events a minute (cuts, plaques, zooms). There is no rhythm to compare`, `Temps: paraugā griezumu nav, tas ir viens plāns; jūsu video ir ${p.got} vizuāli notikumi minūtē (griezumi, plāksnes, tālummaiņas). Ritmu nav ar ko salīdzināt`][i];
      const base = [`Темп: у образца ${p.ref} склеек в минуту, у вашего ролика ${p.got} визуальных событий в минуту (склейки, плашки, зумы)`, `Pace: the example has ${p.ref} cuts a minute, yours has ${p.got} visual events a minute (cuts, plaques, zooms)`, `Temps: paraugam ${p.ref} griezumi minūtē, jūsu video ${p.got} vizuāli notikumi minūtē (griezumi, plāksnes, tālummaiņas)`][i];
      const verdict = s === 'applied' ? ['', '', ''] : s === 'partial' ? [' — близко, но не точно', ' — close, not exact', ' — tuvu, bet ne precīzi'] : [' — заметно отличается', ' — clearly different', ' — ievērojami atšķiras'];
      return `${base}${verdict[i]}`;
    }
    case 'captions': {
      const look = (LOOK_NAME[String(p.look)] ?? LOOK_NAME.phrase)[i];
      const base = [`Титры: ${look}${p.caps ? ', капсом' : ''}`, `Captions: ${look}${p.caps ? ', capitals' : ''}`, `Titri: ${look}${p.caps ? ', lielie burti' : ''}`][i];
      return `${base}${s === 'applied' ? '' : [' (жанр оставил свой вид частично)', ' (the genre kept part of its own look)', ' (žanrs daļēji saglabāja savu izskatu)'][i]}`;
    }
    case 'hook': {
      const kind = (KIND_NAME[String(p.kind)] ?? KIND_NAME.action)[i];
      return s === 'applied' ? [`Хук: ${kind}`, `Hook: ${kind}`, `Ievads: ${kind}`][i] : [`Хук: у образца ${kind}; ИИ учёл это как ориентир`, `Hook: the example uses ${kind}; the AI used it as a guide`, `Ievads: paraugā ${kind}; MI to izmantoja kā norādi`][i];
    }
    case 'length': return [`Длина: образец ${p.ref} с, ваш ролик ${p.got} с`, `Length: example ${p.ref} s, yours ${p.got} s`, `Garums: paraugs ${p.ref} s, jūsu video ${p.got} s`][i];
    case 'unsupported': {
      const list = String(p.list).split(',').map(k => (NOT_AVAILABLE[k] ?? [k, k, k])[i]).join(', ');
      return [`В образце есть: ${list}. Этого у нас пока нет: сделали ритм и титры как в образце.`, `The example has: ${list}. We cannot do these yet: the pace and captions follow the example.`, `Paraugā ir: ${list}. Tā mums pagaidām nav: ritms un titri atbilst paraugam.`][i];
    }
  }
}

/** The one-line summary shown right after the example was read. */
export function skeletonSummary(language: EntryLanguage, sk: ReferenceSkeleton): string {
  const i = col[language];
  const caps = sk.captions.present ? [`титры ${sk.captions.wordsPerCard === 'phrase' ? 'фразами' : `по ${sk.captions.wordsPerCard} сл.`} ${[referenceText(language, 'bandLower'), referenceText(language, 'bandMiddle'), referenceText(language, 'bandTop')][['lower', 'middle', 'top'].indexOf(sk.captions.band)]}`, `captions ${sk.captions.wordsPerCard === 'phrase' ? 'by phrase' : `${sk.captions.wordsPerCard} word(s)`} ${[referenceText(language, 'bandLower'), referenceText(language, 'bandMiddle'), referenceText(language, 'bandTop')][['lower', 'middle', 'top'].indexOf(sk.captions.band)]}`, `titri ${sk.captions.wordsPerCard === 'phrase' ? 'frāzēm' : `pa ${sk.captions.wordsPerCard} vārd.`} ${[referenceText(language, 'bandLower'), referenceText(language, 'bandMiddle'), referenceText(language, 'bandTop')][['lower', 'middle', 'top'].indexOf(sk.captions.band)]}`][i] : '';
  const head = [`${Math.round(sk.durationSec)} с, ${sk.cutsPerMin} склеек в минуту`, `${Math.round(sk.durationSec)} s, ${sk.cutsPerMin} cuts a minute`, `${Math.round(sk.durationSec)} s, ${sk.cutsPerMin} griezumi minūtē`][i];
  return [head, caps].filter(Boolean).join(', ');
}

export const reportLines = (language: EntryLanguage, report: ReferenceReport) => report.traits.map(t => traitLine(language, t));
