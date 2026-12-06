import type { MontageGenre } from './claude/plan';

/**
 * MONTAGE-GENRES §4.2: words that point at a genre, in ru, en and lv. Stems, not whole words (Russian and Latvian inflect).
 * A match needs a letter boundary on the left (JS \b does not know Cyrillic), the right side stays open for endings.
 * The lexicon is a hint for the detector, never a verdict: one weak word moves the score a little, a few strong ones decide.
 */
const stems = (list: string[]) => new RegExp(`(?<![\\p{L}\\d])(?:${list.join('|')})`, 'giu');

export const GENRE_LEXICON: Partial<Record<MontageGenre, RegExp>> = {
  expert_tip: stems(['совет', 'важно', 'запомните', 'рекомендую', 'правило', 'профессионал', 'нюанс', 'tip\\b', 'tips\\b', 'advice', 'important', 'remember', 'rule of', 'pro tip', 'padom', 'svarīgi', 'atcerieties', 'iesaku', 'noteikum', 'profesionāl']),
  listicle: stems(['первое', 'второе', 'третье', 'четвёртое', 'четвертое', 'пятое', 'во-первых', 'во-вторых', 'в-третьих', 'номер (?:один|два|три|четыре)', 'пункт', 'first,', 'second,', 'third,', 'number (?:one|two|three|four)', 'reason (?:one|two|three)', 'pirmkārt', 'otrkārt', 'treškārt', 'pirmais', 'otrais', 'trešais', 'numurs (?:viens|divi|trīs)']),
  myth_truth: stems(['миф', 'на самом деле', 'многие думают', 'это неправда', 'правда в том', 'заблужден', 'myth', 'actually,', 'the truth is', 'people think', 'not true', 'misconception', 'mīts', 'mīti', 'patiesībā', 'daudzi domā', 'nav taisnība', 'maldīg']),
  news_reaction: stems(['сегодня вышл', 'новост', 'все обсуждают', 'только что объявил', 'тренд', 'breaking', 'just announced', 'everyone is talking', 'news', 'trending', 'ziņas', 'tikko paziņoj', 'visi runā', 'tendenc']),
  tutorial: stems(['шаг', 'сначала', 'потом', 'берём', 'берем', 'нажимаем', 'как сделать', 'инструкци', 'step', 'first you', 'then you', 'how to', 'next,', 'click', 'solis', 'vispirms', 'pēc tam', 'kā izdarīt', 'nospiežam', 'norādījum']),
  product_review: stems(['обзор', 'распаковк', 'комплект', 'характеристик', 'вот он', 'review', 'unboxing', 'specs', 'in the box', 'here it is', 'apskat', 'izpakošan', 'komplektācij', 'specifikācij', 'lūk,']),
  before_after: stems(['до и после', 'было[^.]{0,20}стало', 'разниц', 'before and after', 'before/after', 'the difference', 'pirms un pēc', 'bija[^.]{0,20}kļuva', 'atšķirīb']),
  case_result: stems(['клиент', 'задач', 'сделали', 'результат', 'проект', 'кейс', 'client', 'case study', 'project', 'we did', 'the brief', 'klients', 'klientam', 'uzdevum', 'izdarījām', 'rezultāt', 'projekt', 'gadījum']),
  process_asmr: stems(['asmr', 'как делается', 'как мы делаем', 'процесс', 'how it\'s made', 'how it is made', 'satisfying', 'kā tas tiek darīts', 'process']),
  comedy_sketch: stems(['скетч', 'смешно', 'прикол', 'когда клиент', 'когда ты', 'шутк', 'я:', 'он:', 'она:', 'sketch', 'funny', 'joke', 'when (?:the|your) client', 'me:', 'him:', 'her:', 'skeč', 'smieklīg', 'joks', 'kad klients', 'es:', 'viņš:', 'viņa:']),
  meme_trend: stems(['pov', 'никто:', 'под звук', 'мем', 'nobody:', 'meme', 'trend sound', 'neviens:', 'mēms', 'trends']),
  story: stems(['однажды', 'был случай', 'история', 'когда я', 'расскажу', 'это было', 'once ', 'story time', 'one day', 'i remember', 'let me tell', 'reiz ', 'stāsts', 'atceros', 'pastāstīšu']),
  vlog: stems(['влог', 'утро', 'день из жизни', 'сейчас едем', 'сейчас еду', 'а теперь', 'мой день', 'vlog', 'morning', 'day in the life', 'my day', 'vlogs', 'rīts', 'diena manā dzīvē', 'tagad braucam', 'mana diena']),
  ugc_ad: stems(['я купил', 'честно', 'попробовал', 'отзыв', 'реклама', 'таргет', 'i bought', 'honest', 'i tried', 'testimonial', 'advert', ' ad\\b', 'es nopirku', 'godīgi', 'izmēģināju', 'atsauksm', 'reklām']),
  promo: stems(['скидк', 'акци', 'только до', 'новинк', 'открыти', 'приходите', 'розыгрыш', 'распродаж', 'sale', 'discount', 'offer', 'only until', 'new arrival', 'grand opening', 'giveaway', 'come visit', 'atlaid', 'akcij', 'tikai līdz', 'jaunum', 'atklāšan', 'konkurs', 'izpārdošan']),
  interview_clip: stems(['интервью', 'подкаст', 'гость', 'расскажите', 'interview', 'podcast', 'guest', 'tell us', 'intervij', 'podkāst', 'viesis', 'pastāstiet']),
  bts: stems(['закулис', 'как мы', 'наша команда', 'склад', 'производств', 'за кадром', 'behind the scenes', 'our team', 'warehouse', 'how we make', 'aizkulis', 'mūsu komand', 'noliktav', 'ražošan']),
};

/** «3 ошибки», «five ways», «5 padomi»: a count right before a list noun in the first words of the video. */
export const LIST_COUNT_PHRASE = new RegExp(
  '(?<![\\p{L}\\d])(?:\\d{1,2}|два|две|три|четыре|пять|шесть|семь|восемь|девять|десять|two|three|four|five|six|seven|eight|nine|ten|divi|trīs|četri|pieci|seši|septiņi|astoņi|deviņi|desmit)\\s+' +
  '(?:ошибк|совет|причин|способ|факт|правил|вещ|привыч|шаг|лайфхак|mistakes?|tips?|ways?|reasons?|things?|facts?|rules?|hacks?|habits?|steps?|kļūd|padom|veid|iemesl|lietas|fakt|noteikum|ieradum|soļ)',
  'iu',
);

/** Matches of the genre's stems in a text (each stem hit counts once per occurrence, capped by the caller). */
export function lexiconHits(text: string): Partial<Record<MontageGenre, number>> {
  const out: Partial<Record<MontageGenre, number>> = {};
  for (const [genre, pattern] of Object.entries(GENRE_LEXICON) as [MontageGenre, RegExp][]) {
    pattern.lastIndex = 0;
    const hits = text.match(pattern)?.length ?? 0;
    if (hits) out[genre] = Math.min(8, hits);
  }
  return out;
}
