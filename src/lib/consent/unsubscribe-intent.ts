/**
 * S14 (03-spec §8): клиент пишет «не пишите мне», «отпишите», «stop», «nerakstiet vairs» — это просьба прекратить автосообщения,
 * даже если слова «STOP» нет. Распознавание ПРАВИЛАМИ (RU / LV / EN), без модели: поэтому оно одинаково безопасно для Polar,
 * где текст клиентов в ИИ не уходит. Чистая функция, без базы (тест `unsubscribe-intent`).
 *
 *   yes   — ясная просьба: автосообщения прекращаются, владельцу и менеджерам строка в ленте;
 *   maybe — похоже, но неясно («надоело», «спам»): только строка в ленте «Возможно…», автосообщения идут;
 *   no    — обычный текст, в том числе «не пишите в Instagram, пишите в WhatsApp», «отпишите цену» (так по-русски просят ответить),
 *           отмена заказа или визита («atteikties no pasūtījuma», «отмените запись»), «don't send the invoice yet».
 */
export type UnsubVerdict = { verdict: "yes" | "maybe" | "no"; lang?: "ru" | "lv" | "en"; rule?: string };
const NO: UnsubVerdict = { verdict: "no" };

const LONG = 400;

/** Нижний регистр, «ё»→«е», знаки → пробелы. */
const plainRu = (s: string) => s.toLowerCase().replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\s+/g, " ").trim();
/** То же, но без диакритики (ā→a, ņ→n, é→e): для LV и EN. «й» тут ломается, поэтому RU разбираем отдельно. */
const plainLat = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\s+/g, " ").trim();

/**
 * `obj` — глагол «не пишите / перестаньте / удалите меня / atteikties / don't send» сам по себе ещё не отписка: отписка, только если дальше
 * нет дополнения («не пишите мне больше») или дополнение — сообщения, рассылка, реклама, список («nesūtiet ziņas», «отпишите меня от
 * рассылки»). «Atteikties no pasūtījuma», «don't send the invoice yet», «stop sending me the wrong size», «удалите меня из группы» — нет.
 * `redirect` — клиент переводит разговор на другой канал или время («пишите в вотсап», «звоните вечером»): ищем по всему хвосту.
 */
type Rule = { id: string; re: RegExp; obj?: boolean; strength?: "yes" | "maybe" };
/**
 * `notObject` — дополнение, которое точно не про сообщения (заказ, визит, счёт, курьер, размер): правило отклонено уверенно, это «нет».
 * `gray` — слова «хватит / не надо / stop / pietiek / nevajag» или отрицание рядом со словами «писать / сообщения / рассылка»: правила
 * не уверены, решает модель (HomeStory) или человек.
 */
type Lang = { rules: Rule[]; filler: RegExp; object: RegExp; redirect: RegExp; notObject: RegExp; stop: RegExp; neg: RegExp; msg: RegExp };

// Без \b: он не работает с кириллицей и латышскими буквами, границы слов задаём пробелами (текст уже нормализован). `\S*` дочитывает слово.
const RU: Lang = {
  rules: [
    { id: "ru.dont_write", re: /(?:^| )не (?:пиши(?:те)?|присылай(?:те)?|шли(?:те)?|отправляй(?:те)?|беспокой(?:те)?|тревожь(?:те)?)(?= |$)/, obj: true },
    { id: "ru.no_more", re: /(?:^| )больше не (?:пиши|звони|присыла|шли|отправля|беспоко)\S*/, obj: true },
    { id: "ru.stop_writing", re: /(?:^| )(?:перестань(?:те)?|прекрати(?:те)?|хватит) (?:мне )?(?:писать|слать|присылать|звонить|отправлять|рассылк\S*|спам\S*|сообщен\S*)/, obj: true },
    { id: "ru.unsubscribe_me", re: /(?:^| )отпиши(?:те)? (?:меня|от)(?= |$)/, obj: true },
    // «Отпишите» одним словом — просьба отписать; «отпишите цену» — просьба ответить, это не она.
    { id: "ru.unsubscribe_alone", re: /^(?:пожалуйста |пож )?отпиши(?:те)?(?: пожалуйста| пож)?$/ },
    { id: "ru.unsubscribe", re: /(?:^| )(?:отписаться|отписка|отпишусь|отписываюсь)(?= |$)/ },
    { id: "ru.remove_me", re: /(?:^| )(?:удалите|уберите|исключите|удали|убери|исключи) (?:меня|мой номер|мой телефон|мой адрес|мою почту|мои данные)(?= |$)/, obj: true },
    { id: "ru.dont_want", re: /(?:^| )не (?:хочу|желаю) (?:больше )?(?:получать|видеть|читать)(?: (?:ваши|эти|такие|любые))? (?:сообщен|рассылк|реклам|смс|письм|уведомлен)/ },
    { id: "ru.no_mailing", re: /(?:^| )не (?:нужн[аыо]|надо) (?:мне )?(?:ваш[аиу]|эт[аиу])? ?(?:рассылк|реклам|спам)/ },
    { id: "ru.leave_alone", re: /(?:^| )(?:отстаньте|отстань|оставьте меня в покое|не донимайте)(?= |$)/ },
    { id: "ru.spam", re: /(?:^| )(?:спам|надоели|надоело|достали|задолбали)(?= |$)/, strength: "maybe" },
  ],
  filler: /^(?:мне|меня|мой|мою|мои|вам|нам|больше|более|пожалуйста|пож|вообще|совсем|никогда|ничего|никаких|и|не|а|из|с|со|от|ваш\S*|эт(?:и|их|у|а|о)|так(?:ие|их)|любые|всех|все|писать|пишите|звонить|звоните|присылать|присылайте|слать|шлите|беспокоить|беспокойте|отправлять|отправляйте)$/,
  object: /^(?:сообщ|рассыл|реклам|спам|смс|sms|письм|уведомлен|новост|акци|предложен|баз|списк|список|номер|контакт|данн)/,
  redirect: /(?:^| )(?:(?:пишите|напишите|звоните|позвоните|пиши|звони|пишем|присылайте)(?: мне)? (?:в|на|по|через|туда)|(?:в|на|по|через) (?:вотсап\S*|ватсап\S*|whatsapp|телеграм\S*|telegram|инстаграм\S*|instagram|почт\S*|email|e mail|вайбер\S*|viber|мессенджер\S*|директ\S*|телефон\S*|работ\S*)|ночью|утром|вечером|днем|днём|рано|поздно|в выходные|после \d|до \d|сюда|здесь|тут)(?= |$)/,
  notObject: /^(?:запис|заказ|сч[её]т|курьер|доставк|визит|замер|ткан|размер|групп|встреч|оплат|предоплат|договор|фото|образц|товар)/,
  stop: /(?:^| )(?:хватит|достаточно|не надо|ненадо|не нужно|не стоит|прекрати\S*|перестань\S*|стоп|отстан\S*|неинтересно|не интересно|не интересует)(?= |$)/,
  neg: /(?:^| )(?:не|нет|ни|без)(?= |$)/,
  msg: /(?:^| )(?:писа\S*|пиш\S*|сообщен\S*|рассыл\S*|реклам\S*|спам\S*|смс|sms|уведомлен\S*|присыла\S*|акци\S*)(?= |$)/,
};

const LV: Lang = {
  rules: [
    { id: "lv.dont_write", re: /(?:^| )(?:nerakstiet|neraksti|nesutiet|nesuti|netraucejiet|neturpiniet rakstit|neturpiniet sutit)(?= |$)/, obj: true },
    { id: "lv.no_more", re: /(?:^| )vairs (?:nerakstiet|neraksti|nesutiet|nezvaniet|netraucejiet)(?= |$)/, obj: true },
    { id: "lv.pls_stop", re: /(?:^| )(?:partrauciet|parstajiet|partrauc|parstaj) (?:rakstit|sutit|zvanit|zinas|reklamu|kontaktesanos)(?= |$)/, obj: true },
    { id: "lv.unsubscribe", re: /(?:^| )(?:atrakstities|atrakstieties|atrakstit mani|atrakstiet mani|atrakstos|atcelt abonesanu|atceliet abonesanu)(?= |$)/ },
    // «Atteikties» / «atsakos» / «atceliet» — отказ от чего угодно (заказа, визита, времени): отписка, только если от сообщений.
    { id: "lv.refuse", re: /(?:^| )(?:atteikties|atteicos|atsakos|atsakamies|atsakities|atceliet man|atcelt man|atceliet|atcelt)(?= |$)/, obj: true },
    { id: "lv.remove_me", re: /(?:^| )(?:dzest mani|dzesiet mani|izdzesiet mani|izdzest mani|nonemiet mani|nonemt mani)(?= |$)/, obj: true },
    { id: "lv.dont_want", re: /(?:^| )(?:negribu|nevelos|nevelamies) (?:vairs )?(?:sanemt|lasit|dzirdet|redzet)(?= |$)/, obj: true },
    { id: "lv.leave_alone", re: /(?:^| )(?:atstajiet mani (?:miera|mier)|liec mani miera|liekiet mani miera)(?= |$)/ },
    { id: "lv.spam", re: /(?:^| )(?:spams|nogurdinat|apnikat|apnicis|apnikusi)(?= |$)/, strength: "maybe" },
  ],
  filler: /^(?:man|mani|mums|vairs|ludzu|nekad|neko|no|jusu|jus|sadas|sadus|jebkadas|jebkadus|sis|sos|so|un|ari|ne|visas|visus|rakstit|sutit|zvanit|nezvaniet|nerakstiet|nesutiet)$/,
  object: /^(?:zin|zinoj|reklam|spam|sms|e past|epast|vestul|pazinoj|abones|jaunum|piedavaj|sarakst|datubaz|baz|numur|kontakt|dati|datus)/,
  redirect: /(?:^| )(?:(?:rakstiet|zvaniet|raksti|zvani|sutiet)(?: man)? (?:uz|pa|caur)|(?:uz|pa|caur) (?:whatsapp|watsapp|vatsap\S*|telegram\S*|instagram\S*|e pastu|epastu|e pasts|sms|viber|messenger|telefonu|darbu)|vakaros|vakara|naktis|nakti|no rita|rita|velu|agri|brivdienas|pec \d|lidz \d|seit|te)(?= |$)/,
  notObject: /^(?:pasut|vizit|merisan|piegad|rekin|laik|kurjer|grup|tiksan|apmaks|ligum|paraug|prec|foto)/,
  stop: /(?:^| )(?:pietiek|nevajag|nav vajadzigs|nav vajadzigas|beidziet|beidz|neinterese|nav interesanti)(?= |$)/,
  neg: /(?:^| )(?:ne|nav|nekad)(?= |$)/,
  msg: /(?:^| )(?:rakst\S*|zin\S*|sut\S*|reklam\S*|spam\S*|sms|pazinojum\S*|akcij\S*)(?= |$)/,
};

const EN: Lang = {
  rules: [
    { id: "en.stop_doing", re: /(?:^| )stop (?:messaging|texting|writing|emailing|e mailing|contacting|sending|calling|spamming|bothering|pinging)(?= |$)/, obj: true },
    { id: "en.dont", re: /(?:^| )(?:do not|don t|dont|please do not|never) (?:message|text|write|email|e mail|contact|send|bother|ping)(?= |$)/, obj: true },
    { id: "en.unsubscribe", re: /(?:^| )(?:unsubscribe|unsub|opt out|optout|opt me out)(?= |$)/ },
    { id: "en.remove_me", re: /(?:^| )(?:take me off|remove me from|remove me|delete me from|delete me)(?= |$)/, obj: true },
    { id: "en.no_more", re: /(?:^| )no more (?:messages|texts|emails|e mails|marketing|promotions|promos|spam|calls)(?= |$)/ },
    { id: "en.leave_alone", re: /(?:^| )leave me alone(?= |$)/ },
    { id: "en.dont_want", re: /(?:^| )i (?:do not|don t|dont) want (?:to receive|to get|receiving|getting|any more|anymore)(?= |$)/, obj: true },
    { id: "en.spam", re: /(?:^| )(?:spam|spammer|stop it)(?= |$)/, strength: "maybe" },
  ],
  filler: /^(?:me|us|again|anymore|any|more|please|pls|plz|from|your|you|these|those|this|such|the|all|of|and|or|ever|never|now|stop|don t|dont|do|not|call|calling|text|texting|messaging|emailing|contacting|sending)$/,
  object: /^(?:messag|text|sms|email|e mail|mail|marketing|promo|newsletter|spam|notification|offer|ad$|ads$|advert|list|mailing|database|anything|contact)/,
  redirect: /(?:^| )(?:instead|but|(?:call|email|e mail|write|text|message) me (?:on|at|via|in)|use|via|on whatsapp|on instagram|on telegram|by email|only|after|before|until|during|late|early|tonight|at night|at work|on weekends|here)(?= |$)/,
  notObject: /^(?:invoice|order|courier|delivery|size|wrong|booking|appointment|visit|slot|bill|payment|waiting|measur|contract|sample|photo|parcel|package)/,
  stop: /(?:^| )(?:stop|enough|no thanks|no thank you|not interested|no need|quit it)(?= |$)/,
  neg: /(?:^| )(?:no|not|never|don t|dont|do not)(?= |$)/,
  msg: /(?:^| )(?:messag\S*|text\S*|sms|e?mails?|e mails?|newsletter\S*|spam\S*|promo\S*|ads|marketing|notification\S*|offers?)(?= |$)/,
};

/** «stop», «стоп», «please stop», «stop it now» — одно-два слова целиком. */
const STOP_SHORT = /^(?:please |pls |plz |пожалуйста |ludzu )?(?:stop|стоп|stoppp?|stops|stop it|stop now)(?: now| please| pls| plz| пожалуйста| ludzu)?$/;

/** Хвост после глагола: пусто (после «мне / больше / vairs / again») — да; первое значимое слово — сообщения/рассылка/список — да; иначе нет. */
function aboutMessages(tail: string, L: Lang): boolean {
  const words = tail.split(" ").filter(Boolean);
  let i = 0;
  while (i < words.length && L.filler.test(words[i])) i++;
  if (i >= words.length) return true;
  return L.object.test(words.slice(i, i + 2).join(" "));
}

function run(L: Lang, text: string, lang: "ru" | "lv" | "en"): UnsubVerdict | null {
  for (const r of L.rules) {
    const m = r.re.exec(text);
    if (!m) continue;
    const tail = text.slice(m.index + m[0].length).trim();
    // «Не пишите мне в Instagram, пишите в WhatsApp» / «звоните вечером» / «don't text me after 10pm»: другой канал или время.
    if (r.obj && L.redirect.test(tail)) continue;
    if (r.obj && !aboutMessages(tail, L)) continue;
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

/**
 * Три класса для разбора входящего (`applyUnsubscribeIntent`):
 *   yes  — правила уверены, что это отписка (то же, что `detectUnsubscribe` → yes);
 *   no   — обычный текст ИЛИ правило уверенно отклонено (другой канал или время, объект — заказ, визит, счёт, размер);
 *   gray — правила не уверены: «возможно» из `detectUnsubscribe` (спам, надоело, длинное письмо), правило отклонено из-за неясного
 *          дополнения («не пишите про акции»), или есть «хватит / не надо / stop / pietiek / nevajag / not interested», или отрицание
 *          рядом со словами «писать / сообщения / рассылка / ziņas / messages». Серое решает модель (только HomeStory) или человек.
 */
export type UnsubClass = { kind: "yes" | "gray" | "no"; lang?: "ru" | "lv" | "en"; rule?: string };

/** Что правила сказали о совпавших глаголах: уверенное «нет» (другой канал / не про сообщения) или неясное дополнение. */
function rejected(L: Lang, text: string): "sure" | "unclear" | null {
  let out: "sure" | "unclear" | null = null;
  for (const r of L.rules) {
    const m = r.re.exec(text);
    if (!m || !r.obj) continue;
    const tail = text.slice(m.index + m[0].length).trim();
    if (L.redirect.test(tail)) return "sure";
    if (aboutMessages(tail, L)) continue;
    const words = tail.split(" ").filter(Boolean);
    let i = 0;
    while (i < words.length && L.filler.test(words[i])) i++;
    // «не шлите пока счёт», «atsakos no šī laika»: объект может стоять через одно-два слова.
    if (words.slice(i, i + 3).some((w) => L.notObject.test(w))) return "sure";
    out = "unclear";
  }
  return out;
}

export function classifyUnsubscribe(raw: string | null | undefined): UnsubClass {
  const v = detectUnsubscribe(raw);
  if (v.verdict === "yes") return { kind: "yes", lang: v.lang, rule: v.rule };
  if (v.verdict === "maybe") return { kind: "gray", lang: v.lang, rule: v.rule };
  const src = (raw ?? "").trim();
  if (!src) return { kind: "no" };
  const ru = plainRu(src), lat = plainLat(src);
  const langs: [Lang, string, "ru" | "lv" | "en"][] = [[RU, ru, "ru"], [LV, lat, "lv"], [EN, lat, "en"]];
  const verdicts = langs.map(([L, text]) => rejected(L, text));
  if (verdicts.includes("sure")) return { kind: "no" };
  const unclear = verdicts.indexOf("unclear");
  if (unclear >= 0) return { kind: "gray", lang: langs[unclear][2], rule: "gray.object" };
  for (const [L, text, lang] of langs) {
    if (L.stop.test(text)) return { kind: "gray", lang, rule: "gray.stop" };
    if (L.neg.test(text) && L.msg.test(text) && !L.redirect.test(text)) return { kind: "gray", lang, rule: "gray.neg_msg" };
  }
  return { kind: "no" };
}
