/**
 * S14 (03-spec §8): клиент пишет «не пишите мне», «отпишите», «stop», «nerakstiet vairs» — это просьба прекратить автосообщения,
 * даже если слова «STOP» нет. Распознавание ПРАВИЛАМИ (RU / LV / EN), без модели: поэтому оно одинаково безопасно для Polar,
 * где текст клиентов в ИИ не уходит. Чистая функция, без базы (тест `unsubscribe-intent`).
 *
 *   yes   — ясная просьба: автосообщения прекращаются, владельцу и менеджерам строка в ленте;
 *   maybe — похоже, но неясно («надоело», «спам»): только строка в ленте «Возможно…», автосообщения идут;
 *   no    — обычный текст, в том числе «не пишите в Instagram, пишите в WhatsApp» и «отпишите цену» (так по-русски просят ответить).
 */
export type UnsubVerdict = { verdict: "yes" | "maybe" | "no"; lang?: "ru" | "lv" | "en"; rule?: string };
const NO: UnsubVerdict = { verdict: "no" };

const LONG = 400;

/** Нижний регистр, «ё»→«е», знаки → пробелы. */
const plainRu = (s: string) => s.toLowerCase().replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\s+/g, " ").trim();
/** То же, но без диакритики (ā→a, ņ→n, é→e): для LV и EN. «й» тут ломается, поэтому RU разбираем отдельно. */
const plainLat = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\s+/g, " ").trim();

type Rule = { id: string; re: RegExp; /** После совпадения клиент переводит разговор на другой канал или время: это не отписка. */ redirect?: RegExp; strength?: "yes" | "maybe" };

// Без \b: он не работает с кириллицей и латышскими буквами, границы слов задаём пробелами (текст уже нормализован).
const RU: Rule[] = [
  { id: "ru.dont_write", re: /(?:^| )не (?:пиши(?:те)?|присылай(?:те)?|шли(?:те)?|отправляй(?:те)?|беспокой(?:те)?|тревожь(?:те)?)(?= |$)/,
    redirect: /^(?: мне)?(?: (?:пожалуйста|пож))? (?:в |на |по |через |а |лучше|только|до |после |ночью|рано|поздно|утром|вечером|днем|сегодня|завтра|пока)/ },
  { id: "ru.no_more", re: /(?:^| )больше не (?:пиши|звони|присыла|шли|отправля|беспоко)/ },
  { id: "ru.stop_writing", re: /(?:^| )(?:перестань(?:те)?|прекрати(?:те)?|хватит) (?:мне )?(?:писать|слать|присылать|звонить|рассылк|спам|сообщен|отправлять)/ },
  { id: "ru.unsubscribe_me", re: /(?:^| )отпиши(?:те)? (?:меня|от )/ },
  // «Отпишите» одним словом — просьба отписать; «отпишите цену» — просьба ответить, это не она.
  { id: "ru.unsubscribe_alone", re: /^(?:пожалуйста |пож )?отпиши(?:те)?(?: пожалуйста| пож)?$/ },
  { id: "ru.unsubscribe", re: /(?:^| )(?:отписаться|отписка|отпишусь|отписываюсь)(?= |$)/ },
  { id: "ru.remove_me", re: /(?:^| )(?:удалите|уберите|исключите|удали|убери|исключи) (?:меня|мой номер|мой телефон|мой адрес|мою почту|мои данные) ?(?:из|с )?/ },
  { id: "ru.dont_want", re: /(?:^| )не (?:хочу|желаю) (?:больше )?(?:получать|видеть|читать)(?: (?:ваши|эти|такие|любые))? (?:сообщен|рассылк|реклам|смс|письм|уведомлен)/ },
  { id: "ru.no_mailing", re: /(?:^| )не (?:нужн[аыо]|надо) (?:мне )?(?:ваш[аиу]|эт[аиу])? ?(?:рассылк|реклам|спам)/ },
  { id: "ru.leave_alone", re: /(?:^| )(?:отстаньте|отстань|оставьте меня в покое|не донимайте)(?= |$)/ },
  { id: "ru.spam", re: /(?:^| )(?:спам|надоели|надоело|достали|задолбали)(?= |$)/, strength: "maybe" },
];

const LV: Rule[] = [
  { id: "lv.dont_write", re: /(?:^| )(?:nerakstiet|neraksti|nesutiet|nesuti|netraucejiet|neturpiniet rakstit|neturpiniet sutit)(?= |$)/,
    redirect: /^(?: man)?(?: ludzu)? (?:uz |pa |ar |caur |bet |tikai |vakaros|nakti|rit|rita|riit|agri|velu|sodien|ses|rit|laiku|whatsapp|instagram|e pastu|epastu|telegram)/ },
  { id: "lv.no_more", re: /(?:^| )vairs (?:nerakstiet|neraksti|nesutiet|nezvaniet|netraucejiet)/ },
  { id: "lv.pls_stop", re: /(?:^| )(?:partrauciet|parstajiet|partrauc|parstaj) (?:rakstit|sutit|zvanit|zinas|reklamu|kontaktesanos)/ },
  { id: "lv.unsubscribe", re: /(?:^| )(?:atrakstities|atrakstieties|atrakstit mani|atrakstiet mani no|atrakstos no|atteikties|atteicos|atsakos no|atsakities no|atcelt abonesanu|atceliet abonesanu|atceliet man|atcelt man)(?= |$)/ },
  { id: "lv.remove_me", re: /(?:^| )(?:dzest mani|dzesiet mani|izdzesiet mani|izdzest mani|nonemiet mani|nonemt mani) / },
  { id: "lv.dont_want", re: /(?:^| )(?:negribu|nevelos|nevelamies) (?:vairs )?(?:sanemt|lasit|dzirdet|redzet)(?: (?:jusu|sadas|jebkadas))? ?(?:zinas|zinojumus|reklamu|e pastus|sms|vestules|paziņojumus|pazinojumus)?/ },
  { id: "lv.leave_alone", re: /(?:^| )(?:atstajiet mani (?:miera|mier)|liec mani miera|liekiet mani miera)(?= |$)/ },
  { id: "lv.spam", re: /(?:^| )(?:spams|nogurdinat|apnikat|apnicis|apnikusi)(?= |$)/, strength: "maybe" },
];

const EN: Rule[] = [
  { id: "en.stop_doing", re: /(?:^| )stop (?:messaging|texting|writing|emailing|e mailing|contacting|sending|calling|spamming|bothering|pinging)(?: me)?(?= |$)/ },
  { id: "en.dont", re: /(?:^| )(?:do not|don t|dont|please do not|never) (?:message|text|write|email|e mail|contact|send|bother|ping)(?: me)?(?: again| anymore| any more)?(?= |$)/,
    redirect: /^(?: me)?(?: again| anymore| any more)?(?: please)?,? ?(?: |$)(?:instead|but |call me|email me|write me|text me|use |via |on |in |at |only|after|before|until|during|late|early|at night|in the)/ },
  { id: "en.unsubscribe", re: /(?:^| )(?:unsubscribe|unsub|opt out|optout|opt me out|take me off|remove me from)(?= |$)/ },
  { id: "en.no_more", re: /(?:^| )no more (?:messages|texts|emails|e mails|marketing|promotions|promos|spam|calls)(?= |$)/ },
  { id: "en.leave_alone", re: /(?:^| )(?:leave me alone|stop contacting me|stop sending me)(?= |$)/ },
  { id: "en.dont_want", re: /(?:^| )i (?:do not|don t|dont) want (?:to receive|any more|anymore|your|these)(?= |$)/ },
  { id: "en.spam", re: /(?:^| )(?:spam|spammer|stop it)(?= |$)/, strength: "maybe" },
];

/** «stop», «стоп», «please stop», «stop it now» — одно-два слова целиком. */
const STOP_SHORT = /^(?:please |pls |plz |пожалуйста |ludzu )?(?:stop|стоп|stoppp?|stops|stop it|stop now)(?: now| please| pls| plz| пожалуйста| ludzu)?$/;

function run(rules: Rule[], text: string, lang: "ru" | "lv" | "en"): UnsubVerdict | null {
  for (const r of rules) {
    const m = r.re.exec(text);
    if (!m) continue;
    if (r.redirect) {
      // «Не пишите мне в Instagram, пишите в WhatsApp» / «don't text me after 10pm»: канал или время, а не отказ от всего.
      const tail = text.slice(m.index + m[0].length);
      if (r.redirect.test(tail)) continue;
    }
    return { verdict: r.strength ?? "yes", lang, rule: r.id };
  }
  return null;
}

export function detectUnsubscribe(raw: string | null | undefined): UnsubVerdict {
  const src = (raw ?? "").trim();
  if (!src) return NO;
  const ru = plainRu(src), lat = plainLat(src);
  if (!ru) return NO;
  // Короткое «stop» / «стоп» целиком (то же, что `isStopMessage`, но с «please stop», «stop it now»).
  if (STOP_SHORT.test(lat) || STOP_SHORT.test(ru)) return { verdict: "yes", lang: /[а-я]/.test(ru) ? "ru" : "en", rule: "stop.short" };
  let out: UnsubVerdict | null = null;
  const hits = [run(RU, ru, "ru"), run(LV, lat, "lv"), run(EN, lat, "en")].filter((x): x is UnsubVerdict => !!x);
  out = hits.find((h) => h.verdict === "yes") ?? hits[0] ?? null;
  if (!out) return NO;
  // Длинное письмо, где фраза затерялась: не отключаем сами, но показываем сотруднику.
  if (out.verdict === "yes" && src.length > LONG) return { ...out, verdict: "maybe" };
  return out;
}
