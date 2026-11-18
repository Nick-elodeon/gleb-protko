/**
 * Linter of post texts and ad object names (MARKETING-PLAN M1-9; 13 critique, items on Meta policy and the brand rules). Pure, no I/O.
 *
 * Levels: `block` (never goes out), `warn` (Polar: needs the owner's confirmation with a reason and an evidence link; HomeStory: shown),
 * `info` (a hint). Languages: RU, LV, EN, all dictionaries are applied to any text (a Riga post often mixes them).
 *
 * How false positives are avoided (the corpus in tests/fixtures/lint-corpus must stay at zero):
 *   1. Tokens are matched with word boundaries made of Unicode letters (`\b` does not work for Cyrillic and Latvian), so `health` never
 *      contains `heal`, and `больше` never contains `боль`. Endings are listed explicitly.
 *   2. Exception phrases are masked before matching (`EXCEPTIONS`): health/healthy, treat yourself, «больше», «от всего сердца», «atjaunots grafiks».
 *   3. A health term right after a negation («холод не лечит») is only `info`: the text says the opposite of a promise.
 *   4. «Вы + состояние» is matched only when a pronoun stands within six words before a state word.
 * The dictionaries are versioned: a changed version is a reason to re-run the corpus.
 */
export const LINT_DICT_VERSION = "2026-11-2";

export type LintLevel = "block" | "warn" | "info";
export type LintBusiness = "polar" | "homestory" | null;
export type Finding = { code: string; level: LintLevel; term: string; index: number; message: string; hint: string };

const L = String.raw`\p{L}`;
/** Whole-word matcher: `alts` is a regex alternation that already lists the allowed endings. */
const word = (alts: string) => new RegExp(String.raw`(?<![\p{L}\p{N}_])(?:${alts})(?![\p{L}\p{N}_])`, "giu");

// ------------------------------------------------------------------ exceptions (masked before matching)

export const EXCEPTIONS: RegExp[] = [
  word(String.raw`health${L}*`),
  /treat\s+yourself/giu,
  /treat\s+(?:your\s+)?(?:self|friends|family|guests)/giu,
  word(String.raw`больш${L}*|боле${L}*`),
  /от\s+всего\s+сердца/giu,
  /atjaunots\s+(?:grafiks|laiks|darba\s+laiks)/giu,
];

function mask(text: string): string {
  let out = text;
  for (const re of EXCEPTIONS) { re.lastIndex = 0; out = out.replace(re, (m) => " ".repeat(m.length)); }
  return out;
}

// ------------------------------------------------------------------ dictionaries

/** A promise of cure or a guaranteed result: never. */
const HEALTH_PROMISE = word([
  // RU
  String.raw`лечит(?:ь|ся)?`, String.raw`лечат`, String.raw`лечим`, String.raw`вылечи(?:т|м|ть|шь)`, String.raw`излечива(?:ет|ют)`, String.raw`излечи(?:т|ть)`, String.raw`исцеля(?:ет|ют)`, String.raw`исцели(?:т|ть)`,
  String.raw`лечени(?:е|я|ю|ем|и)`, String.raw`лечебн${L}*`, String.raw`терапевтическ${L}*\s+эффект${L}*`, String.raw`избавля(?:ет|ют)\s+от\s+(?:болезн${L}*|депресси${L}*|диабет${L}*)`, String.raw`избавит\s+от\s+(?:болезн${L}*|депресси${L}*)`,
  // M1 review: «избавит / избавляет от боли (в спине)» is a cure promise too
  String.raw`избав(?:ит|ят|ляет|ляют|иться)\s+от\s+(?:бол(?:и|ей|ь|ям)|отёк${L}*|отек${L}*|целлюлит${L}*|бессонниц${L}*|тревог${L}*|мигрен${L}*|артрит${L}*)`,
  String.raw`(?:get\s+rid\s+of|cures?\s+your)\s+(?:back\s+|joint\s+|chronic\s+)?pain`, String.raw`atbrīvo(?:s|jas)?\s+no\s+(?:sāpēm|slimīb${L}*|bezmieg${L}*)`,
  // EN
  String.raw`cures?`, String.raw`cured`, String.raw`curing`, String.raw`heals?`, String.raw`healed`, String.raw`treats?\s+(?:the\s+)?(?:disease|depression|anxiety|insomnia|diabetes|arthritis)`, String.raw`therapeutic\s+effects?`,
  // LV
  String.raw`ārstē(?:t|šana|šanu|s|jam)?`, String.raw`izārstē(?:t|s|jam)?`, String.raw`dziedina(?:t|m|s)?`, String.raw`dziedē(?:t|s)?`, String.raw`dziedniecisk${L}*`,
].join("|"));

/** Guaranteed result. */
const GUARANTEE = word([
  String.raw`гарантир${L}*\s+(?:результат${L}*|выздоровлени${L}*|похудени${L}*|эффект${L}*)`, String.raw`гарантия\s+результата`, String.raw`результат\s+гарантирован${L}*`,
  String.raw`guarantee[sd]?\s+(?:the\s+)?(?:results?|cure|weight\s+loss|effect)`, String.raw`guaranteed\s+(?:results?|effect|weight\s+loss)`,
  String.raw`garantē${L}*\s+rezultāt${L}*`, String.raw`garantēts\s+rezultāts`,
].join("|"));

/** Health effects without «cure»: a claim that needs evidence (Polar: confirmation with a link). */
const HEALTH_CLAIM = word([
  String.raw`укрепля(?:ет|ют)\s+(?:иммунитет|сосуды|сердце|суставы|здоровье)`, String.raw`повыша(?:ет|ют)\s+иммунитет`, String.raw`(?:снима(?:ет|ют)|убира(?:ет|ют)|облегча(?:ет|ют))\s+(?:боль|боли|болей|стресс${L}*|воспалени${L}*|усталост${L}*|напряжени${L}*|депресси${L}*|тревог${L}*)`,
  String.raw`детокс${L}*`, String.raw`омолаживает`, String.raw`жиросжигани${L}*`, String.raw`помога(?:ет|ют)\s+(?:при|от)\s+(?:болезн${L}*|боли|болей|бессонниц${L}*|депресси${L}*|тревог${L}*|артрит${L}*|диабет${L}*)`, String.raw`профилактик${L}*\s+(?:болезн${L}*|простуд${L}*|заболевани${L}*)`,
  String.raw`boosts?\s+(?:your\s+)?immun${L}*`, String.raw`strengthens?\s+(?:the\s+)?immune\s+system`, String.raw`reduces?\s+(?:inflammation|pain|stress|anxiety)`, String.raw`relieves?\s+(?:pain|stress|anxiety)`, String.raw`detox${L}*`, String.raw`burns?\s+fat`, String.raw`anti-?aging`, String.raw`healing`,
  String.raw`stiprina\s+imunitāt${L}*`,
  // M1 review: wordings the first dictionary missed («поможет при болях», «сжигает жир», «pain relief», LV «palīdz pret sāpēm»)
  String.raw`помо(?:жет|гут)\s+(?:при|от)\s+(?:болезн${L}*|бол(?:и|ей|ях|ь)|бессонниц${L}*|депресси${L}*|тревог${L}*|артрит${L}*|диабет${L}*|простуд${L}*)`,
  String.raw`помога(?:ет|ют)\s+(?:при|от)\s+бол(?:ях|ь)`, String.raw`сжига(?:ет|ют)\s+(?:жир${L}*|калори${L}*)`, String.raw`снима(?:ет|ют)\s+отёк${L}*`, String.raw`снима(?:ет|ют)\s+отек${L}*`,
  String.raw`pain\s+relief`, String.raw`relieves?\s+(?:back|joint|muscle|chronic)\s+pain`, String.raw`palīdz\s+(?:pret|pie)\s+(?:sāpēm|slimīb${L}*|bezmieg${L}*|stres${L}*)`, String.raw`pastiprina\s+imunitāt${L}*`, String.raw`mazina\s+(?:sāpes|stresu|iekaisumu|trauksmi)`, String.raw`detoks${L}*`, String.raw`atjauno(?:jas|t|s)?\s+(?:ķermeni|ādu|organismu|šūnas)`, String.raw`dedzina\s+tauk${L}*`,
].join("|"));

const SUPERLATIVE = word([
  String.raw`лучш(?:ий|ая|ее|ие|его|ей|им|ими)`, String.raw`№\s?1`, String.raw`номер\s+один`, String.raw`единственн(?:ый|ая|ое|ые|ого|ой)`, String.raw`самый\s+(?:лучший|эффективный|быстрый|популярный)`, String.raw`100\s?%`, String.raw`абсолютно\s+безопасн${L}*`, String.raw`идеальн${L}*`,
  String.raw`best`, String.raw`number\s+one`, String.raw`#\s?1`, String.raw`the\s+only`, String.raw`100\s?%`, String.raw`perfect`, String.raw`ultimate`,
  String.raw`labāk(?:ais|ā|ie|o)`, String.raw`vienīg(?:ais|ā|ie)`, String.raw`numur\s+viens`, String.raw`ideāl${L}*`, String.raw`100\s?%`,
].join("|"));

const BEFORE_AFTER = word([String.raw`до\s+и\s+после`, String.raw`before\s+(?:and|&)\s+after`, String.raw`pirms\s+un\s+pēc`, String.raw`минус\s+\d+\s?кг`, String.raw`lose\s+\d+\s?(?:kg|lbs?|pounds)`, String.raw`zaudē\s+\d+\s?kg`].join("|"));

const FREE = word([String.raw`бесплатн${L}*`, String.raw`даром`, String.raw`free`, String.raw`bezmaksas${L}*`, String.raw`gratis`].join("|"));

/** Personal state / health condition (Meta: «personal attributes»). Also the dictionary for object names. */
export const STATE_WORDS = word([
  String.raw`депресс${L}*`, String.raw`тревожн${L}*`, String.raw`тревог(?:а|и|у|е|ой)`, String.raw`диабет${L}*`, String.raw`ожирени${L}*`, String.raw`бессонниц${L}*`, String.raw`артрит${L}*`, String.raw`гипертони${L}*`, String.raw`мигрен${L}*`,
  String.raw`боль(?:ю|ю)?`, String.raw`боли`, String.raw`болей`, String.raw`выгорани${L}*`, String.raw`невроз${L}*`, String.raw`паническ${L}*`, String.raw`лишн(?:ий|его|им)\s+вес${L}*`, String.raw`болезн${L}*`, String.raw`стресс${L}*`,
  String.raw`depress${L}*`, String.raw`anxiety`, String.raw`anxious`, String.raw`diabet${L}*`, String.raw`obes${L}*`, String.raw`insomnia`, String.raw`arthritis`, String.raw`migraines?`, String.raw`chronic\s+pain`, String.raw`burnout`, String.raw`overweight`,
  String.raw`depresij${L}*`, String.raw`trauksm${L}*`, String.raw`diabēt${L}*`, String.raw`aptauk${L}*`, String.raw`bezmieg${L}*`, String.raw`artrīt${L}*`, String.raw`migrēn${L}*`, String.raw`sāpes`, String.raw`izdegšan${L}*`,
].join("|"));
const PRONOUN = word([String.raw`вы`, String.raw`вас`, String.raw`вам`, String.raw`вами`, String.raw`ты`, String.raw`тебя`, String.raw`тебе`, String.raw`you`, String.raw`your`, String.raw`you're`, String.raw`jūs`, String.raw`jums`, String.raw`jūsu`, String.raw`tu`, String.raw`tev`, String.raw`tevi`, String.raw`tavas?`].join("|"));
const NEG_BEFORE = new RegExp(String.raw`(?<![\p{L}])(?:не|нет|без|никогда|never|not|no|nav|nevis|bez|nekad)(?![\p{L}])[^.!?\n]{0,30}$`, "iu");

/** Neutral values of `offer` in object names and UTM (a state or a health word is never an offer). */
export const NEUTRAL_OFFERS = ["intro", "trial", "gift", "promo", "evergreen", "event", "season", "newyear", "friend", "bundle", "sample", "consult", "measure", "retarget", "test"];

// ------------------------------------------------------------------ text lint

export type PostLintInput = {
  business: LintBusiness;
  /** Caption and any other copy of the post. */
  text: string;
  hashtags?: string[];
  /** Prices that are in the brief or the catalog; any other price in the text is a finding. */
  allowedPrices?: string[];
  /** `own` | `licensed` | `none` | `library` (Instagram library) | null (not answered). */
  music?: string | null;
  /** The post has a video track (reel, story with video). */
  hasVideo?: boolean;
  /** The text is used in an ad (stricter: personal attributes and library music are blocks). */
  forAd?: boolean;
};

const PRICE = /(?:€\s?\d[\d\s.,]*|\d[\d\s.,]*\s?(?:€|eur\b|euro|евро|eiro))/giu;
const priceKey = (s: string) => { const n = Number.parseFloat(s.replace(/[^\d.,]/g, "").replace(",", ".")); return Number.isFinite(n) ? String(n) : s.toLowerCase(); };

function scan(re: RegExp, text: string): { term: string; index: number }[] {
  re.lastIndex = 0;
  const out: { term: string; index: number }[] = [];
  for (const m of text.matchAll(re)) out.push({ term: m[0].trim(), index: m.index ?? 0 });
  return out;
}
const negated = (text: string, index: number) => NEG_BEFORE.test(text.slice(Math.max(0, index - 40), index));

export function lintText(input: PostLintInput): Finding[] {
  const raw = [input.text, ...(input.hashtags ?? [])].join(" \n ");
  const text = mask(raw);
  const out: Finding[] = [];
  const add = (code: string, level: LintLevel, hit: { term: string; index: number }, message: string, hint: string) => out.push({ code, level, term: hit.term.toLowerCase().replace(/\s+/g, " "), index: hit.index, message, hint });
  const polar = input.business === "polar";

  if (polar) {
    for (const h of scan(HEALTH_PROMISE, text)) {
      if (negated(text, h.index)) add("LINT_HEALTH_PROMISE", "info", h, `«${h.term}» стоит рядом с отрицанием`, "Это не обещание, но проверьте, что фраза не читается как обещание.");
      else add("LINT_HEALTH_PROMISE", "block", h, `Обещание лечения или медицинского эффекта: «${h.term}»`, "Говорите об ощущениях, ритуале и опыте. Лечебные обещания запрещены правилами бренда и рекламы.");
    }
    for (const h of scan(GUARANTEE, text)) add("LINT_GUARANTEE", "block", h, `Гарантия результата: «${h.term}»`, "Уберите гарантию: результат у каждого свой.");
    for (const h of scan(HEALTH_CLAIM, text)) {
      if (negated(text, h.index)) continue;
      add("LINT_HEALTH_CLAIM", "warn", h, `Заявление об эффекте для здоровья: «${h.term}»`, "Нужна ссылка на источник. Без неё замените формулировку на ощущения.");
    }
    for (const h of scan(BEFORE_AFTER, text)) add("LINT_BEFORE_AFTER", "warn", h, `«До и после» или обещание похудения: «${h.term}»`, "Реклама с «до и после» часто отклоняется платформой.");
    for (const h of scan(STATE_WORDS, text)) {
      const before = text.slice(Math.max(0, h.index - 60), h.index);
      const hasPronoun = scan(PRONOUN, before).some((p) => before.slice(p.index + p.term.length).split(/\s+/).filter(Boolean).length <= 6 && !/[.!?\n]/.test(before.slice(p.index)));
      if (hasPronoun) add("LINT_PERSONAL_ATTR", input.forAd ? "block" : "warn", h, `Обращение к состоянию человека: «${h.term}»`, "Meta отклоняет рекламу, которая говорит «у вас такая-то проблема». Пишите о ритуале, а не о диагнозе читателя.");
    }
  }
  for (const h of scan(SUPERLATIVE, text)) add("LINT_SUPERLATIVE", "warn", h, `Превосходная степень или абсолют: «${h.term}»`, "Платформы и закон о рекламе требуют подтверждения. Замените на факт.");
  for (const h of scan(FREE, text)) add("LINT_FREE", "info", h, `«${h.term}»: условия бесплатного должны быть в тексте`, "Укажите, что именно бесплатно и на каких условиях.");

  const allowed = new Set((input.allowedPrices ?? []).map(priceKey));
  for (const h of scan(PRICE, text)) if (!allowed.has(priceKey(h.term))) add("LINT_PRICE", "warn", h, `Цена не из брифа и каталога: «${h.term}»`, "Добавьте цену в бриф или каталог, либо уберите её.");

  const m = lintMusic({ music: input.music ?? null, hasVideo: input.hasVideo ?? false, forAd: input.forAd ?? false });
  if (m) out.push(m);
  return dedupe(out);
}

function dedupe(f: Finding[]): Finding[] {
  const seen = new Set<string>();
  return f.filter((x) => { const k = `${x.code}:${x.term}`; if (seen.has(k)) return false; seen.add(k); return true; }).sort((a, b) => a.index - b.index);
}

// ------------------------------------------------------------------ music

export const MUSIC_VALUES = [
  { value: "own", label: "Своя" }, { value: "licensed", label: "Лицензия" }, { value: "none", label: "Без музыки" }, { value: "library", label: "Из библиотеки Instagram" },
] as const;

/** Instagram library music is licensed for personal accounts only: in an ad it is a block. A video without an answer is a warning. */
export function lintMusic(i: { music: string | null; hasVideo: boolean; forAd: boolean }): Finding | null {
  const f = (level: LintLevel, message: string, hint: string): Finding => ({ code: "LINT_MUSIC", level, term: i.music ?? "—", index: -1, message, hint });
  if (i.music === "library") return i.forAd
    ? f("block", "Музыка из библиотеки Instagram в рекламе", "Библиотека Instagram не лицензирована для рекламы. Используйте свою музыку или лицензию.")
    : f("info", "Музыка из библиотеки Instagram", "Для органического поста это можно; в рекламу такой ролик взять нельзя.");
  if (i.music == null && i.hasVideo) return f("warn", "Не указано, чья музыка в ролике", "Выберите: своя, лицензия или без музыки.");
  return null;
}

// ------------------------------------------------------------------ names (campaigns, groups, audiences, UTM)

export type NameKind = "campaign" | "group" | "audience" | "utm";
export const NAME_KIND_LABEL: Record<NameKind, string> = { campaign: "Название кампании", group: "Название группы", audience: "Название аудитории", utm: "UTM" };

/** A state or health word in a name (Meta reads names of objects too), and a non-neutral `offer`. */
export function lintName(kind: NameKind, name: string): Finding[] {
  const text = mask(name);
  const out: Finding[] = [];
  for (const h of scan(STATE_WORDS, text)) out.push({ code: "LINT_NAME_STATE", level: "block", term: h.term.toLowerCase(), index: h.index, message: `${NAME_KIND_LABEL[kind]} содержит состояние или диагноз: «${h.term}»`, hint: "Назовите по бизнесу и цели: «Polar | Запись | LV». Названия видит платформа." });
  for (const h of scan(HEALTH_PROMISE, text)) out.push({ code: "LINT_NAME_STATE", level: "block", term: h.term.toLowerCase(), index: h.index, message: `${NAME_KIND_LABEL[kind]} содержит лечебное слово: «${h.term}»`, hint: "Уберите медицинскую лексику из названий." });
  const offer = /(?:^|[?&|_\s-])offer[=:_ ]([^&|\s]+)/i.exec(name);
  if (offer) {
    const v = offer[1].toLowerCase();
    if (!NEUTRAL_OFFERS.includes(v)) out.push({ code: "LINT_NAME_OFFER", level: "warn", term: v, index: offer.index, message: `Значение offer «${offer[1]}» не из нейтрального списка`, hint: `Допустимо: ${NEUTRAL_OFFERS.join(", ")}.` });
  }
  return dedupe(out);
}

// ------------------------------------------------------------------ decision

export type Ack = { ruleCode: string; term: string };
export const ackKey = (code: string, term: string) => `${code}:${term.toLowerCase().replace(/\s+/g, " ")}`;

/** Findings that stop the publication: every `block`; for Polar every `warn` without the owner's confirmation. */
export function blocking(findings: Finding[], business: LintBusiness, acks: Ack[] = []): Finding[] {
  const acked = new Set(acks.map((a) => ackKey(a.ruleCode, a.term)));
  return findings.filter((f) => f.level === "block" || (f.level === "warn" && business === "polar" && f.code !== "LINT_PRICE" && f.code !== "LINT_MUSIC" && f.code !== "LINT_COPY" && !acked.has(ackKey(f.code, f.term))));
}
export const summarize = (f: Finding[]) => ({ block: f.filter((x) => x.level === "block").length, warn: f.filter((x) => x.level === "warn").length, info: f.filter((x) => x.level === "info").length });

export function detectLang(text: string): "ru" | "lv" | "en" {
  const cyr = (text.match(/[а-яё]/giu) ?? []).length, lv = (text.match(/[āčēģīķļņšūž]/giu) ?? []).length, lat = (text.match(/[a-z]/giu) ?? []).length;
  if (cyr > lat) return "ru";
  return lv > 0 ? "lv" : "en";
}
