/**
 * Справочники креатива как данные (M3-8, `09` §2–5.5): углы, форматы, хуки, персонажи, офферы и шот-листы съёмки. Код ссылается на ID
 * (`P-07`, `H-06`); агент брифа может назвать только ID из этого списка (валидатор).
 */
export const ANGLES = {
  polar: ["P-RIT", "P-FIRST", "P-CHOICE", "P-PLACE", "P-SPORT", "P-SOCIAL", "P-GIFT", "P-TEAM", "P-COMM", "P-NOVELTY"],
  homestory: ["H-FIT", "H-MEASURE", "H-TIME", "H-CLEAN", "H-LIGHT", "H-NEW", "H-CRAFT", "H-QA", "H-PARTNER"],
} as const;
export const FORMATS = ["reel15", "reel30", "carousel", "photo", "story_seq", "gbp_post", "rsa", "shorts"] as const;
export const HOOK_TYPES = ["scene", "process", "objection_answer", "question", "sensory", "place", "quote", "gift", "behind_scenes", "fact", "result_first", "before_after", "timelapse"] as const;
export const CHARACTERS = ["owner", "trainer", "master", "installer", "client_consented", "hands_only", "silhouette", "no_people", "voiceover_only"] as const;
export const OFFERS = ["first_session", "subscription", "gift", "measure", "cleaning", "none"] as const;
export const TAG_FIELDS = ["angle", "format", "hook_type", "character", "lang_text", "offer"] as const;
export type TagField = (typeof TAG_FIELDS)[number];

/** Codes of the ad name convention `PRC_P-CHOICE_R20_HOBJ_TRN_RU_v1_2611` (09 §5.5). */
export const HOOK_CODES: Record<string, (typeof HOOK_TYPES)[number]> = {
  HSC: "scene", HPR: "process", HOBJ: "objection_answer", HQ: "question", HQS: "question", HSE: "sensory", HPL: "place", HQT: "quote", HGF: "gift",
  HBS: "behind_scenes", HFA: "fact", HRF: "result_first", HBA: "before_after", HTL: "timelapse",
};
export const CHARACTER_CODES: Record<string, (typeof CHARACTERS)[number]> = {
  OWN: "owner", TRN: "trainer", MST: "master", INS: "installer", CLI: "client_consented", HND: "hands_only", SIL: "silhouette", NOP: "no_people", VO: "voiceover_only",
};
export const FORMAT_CODES: Record<string, string> = { R: "reel", C: "carousel", P: "photo", S: "story_seq", G: "gbp_post", SH: "shorts", RSA: "rsa" };

/** Shot lists (09 §4.2–4.3): id → what to shoot. ★ in the source = core shots. */
export const SHOTS: Record<string, string> = {
  "P-01": "Пар над парной/купелью, утро", "P-02": "Ковш воды на камни, рука, пар", "P-03": "Поверхность воды купели, термометр", "P-04": "Вход в купель со спины; тренер лицом",
  "P-05": "Дыхательная практика: силуэты", "P-06": "Тренер: как проходит первая сессия", "P-07": "Владелец отвечает на одно возражение", "P-08": "Дорога: съезд, парковка, вход",
  "P-09": "После сессии: чай, полотенца", "P-10": "За кулисами: дрова, нагрев, лёд", "P-11": "Клиент говорит одну фразу (с согласием)", "P-12": "Групповой кадр «наши» (согласие всех)",
  "P-13": "Фото 4:5: интерьер, детали, свет", "P-14": "Hero 16:9: проход камерой", "P-15": "Запись экрана: как записаться", "P-16": "Таймлапс: закат, снег", "P-17": "Голосовая заметка итогов съёмки", "P-18": "Фото «Что взять / правила»",
  "H-01": "Замер: руки с лазером/рулеткой", "H-02": "Ткань на свету", "H-03": "Мастерская: раскрой, машина, отпаривание", "H-04": "Монтаж: карниз, подъём", "H-05": "Готовый интерьер + движение шторы",
  "H-06": "Пары до/после: один ракурс", "H-07": "Детали: подгиб, ленты, крючки", "H-08": "Снять-почистить-повесить", "H-09": "Мастер: три вопроса", "H-10": "Образцы/каталог тканей",
  "H-11": "Выезд мастера (без номера машины)", "H-12": "Клиент: фраза/отзыв (с согласием)", "H-13": "Таймлапс монтажа комнаты", "H-14": "Hero 16:9: студия, мастерская", "H-15": "Голосовая заметка по закрытому заказу", "H-16": "Фото схемы этапов",
};
/** Which shots feed an angle (a gap «нет клипов P-07» is reported by angle). */
export const ANGLE_SHOTS: Record<string, string[]> = {
  "P-RIT": ["P-01", "P-02", "P-03", "P-05"], "P-FIRST": ["P-04", "P-05", "P-06", "P-09"], "P-CHOICE": ["P-07"], "P-PLACE": ["P-08", "P-13", "P-14", "P-16"], "P-NOVELTY": ["P-01", "P-02", "P-03"],
  "P-TEAM": ["P-06", "P-10"], "P-SOCIAL": ["P-11", "P-12"], "P-GIFT": ["P-13", "P-18"], "P-COMM": ["P-12"], "P-SPORT": ["P-04", "P-05"],
  "H-MEASURE": ["H-01", "H-09"], "H-FIT": ["H-05", "H-06"], "H-CRAFT": ["H-03", "H-07"], "H-CLEAN": ["H-08"], "H-LIGHT": ["H-02", "H-05"], "H-TIME": ["H-13", "H-16"], "H-QA": ["H-09"], "H-NEW": ["H-05", "H-06"], "H-PARTNER": ["H-12"],
};
