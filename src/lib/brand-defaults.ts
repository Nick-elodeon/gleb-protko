import type { Brand } from "./db/schema";

/** Wave 5 brand-kit fields (package A): empty until the owner fills «Знания бренда» (package B). */
const KIT_DEFAULTS = {
  websiteUrl: null, locale: "lv", typography: {}, kitAssets: {}, kitRules: "", about: "", nicheKeywords: [] as string[],
  trendGeo: "LV", competitors: [] as string[], shareDesign: false,
} satisfies Partial<Brand>;

export const DEFAULT_BRAND: Omit<Brand, "updatedAt"> = {
  ...KIT_DEFAULTS,
  id: 1,
  name: "Polar Recovery Club",
  handle: "@polar_recovery_club",
  bookingUrl: "https://prc.altegio.me/company/1359921/personal/select-services",
  address: "Jaunā iela 12, Piņķi",
  colors: { bg: "#0B1B2B", ink: "#06101C", ice: "#BFE6FF", accent: "#5ED0E6", muted: "#8FA9C0" },
  logoAssetId: null,
  tone:
    "Спокойный, уверенный, тёплый — как тренер, который сам каждый день заходит в ледяную воду. " +
    "Коротко, по делу, без пафоса и восклицательных знаков подряд. Говорим про ощущения, ритуал, дыхание, сообщество. " +
    "Обращение на «ты» в RU, «tu» в LV. Эмодзи — максимум 1–2 (❄️ 🧊 🔥).",
  forbiddenClaims:
    "Не обещать лечение, излечение, похудение, иммунитет, «детокс», конкретные медицинские эффекты и сроки. " +
    "Не давать медицинских советов. Для противопоказаний — «проконсультируйся с врачом». " +
    "Не выдумывать цены, акции, отзывы, имена и цифры, которых нет в брифе.",
  defaultLanguages: ["lv", "ru"],
  ctas: { lv: "Pieraksties", ru: "Записаться", en: "Book a session" },
  hashtags: ["#polarrecoveryclub", "#coldplunge", "#ledusvanna", "#recovery", "#piņķi", "#riga"],
  postingSlots: [
    { weekday: 1, time: "08:00", format: "story" },
    { weekday: 1, time: "19:00", format: "post" },
    { weekday: 2, time: "08:00", format: "story" },
    { weekday: 3, time: "12:00", format: "reel" },
    { weekday: 4, time: "08:00", format: "story" },
    { weekday: 4, time: "19:00", format: "carousel" },
    { weekday: 5, time: "08:00", format: "story" },
    { weekday: 6, time: "10:00", format: "reel" },
    { weekday: 0, time: "18:00", format: "story" },
  ],
};

/** HomeStory brand kit (row id = 2). Prices are never invented by AI: none are given here. */
export const HOMESTORY_BRAND: Omit<Brand, "updatedAt"> = {
  ...KIT_DEFAULTS,
  websiteUrl: "https://homestory-riga.com/ru/",
  id: 2,
  name: "HomeStory",
  handle: "@homestory_riga",
  bookingUrl: "https://homestory-riga.com/ru/",
  address: "Brīvības 148A-2, Rīga",
  colors: { bg: "#F3EFE7", ink: "#1F2A24", ice: "#DDE7DF", accent: "#3D6B52", muted: "#7A857D" },
  logoAssetId: null,
  tone:
    "Тёплый, внимательный, как дизайнер, который приходит с образцами тканей. Говорим про свет, фактуру, уют, " +
    "аккуратную работу мастерской. Обращение на «вы». Эмодзи почти не используем.",
  forbiddenClaims:
    "Не называть цены и сроки, которых нет в брифе. Не обещать «вечную» чистоту и выведение любых пятен. " +
    "Скидки не суммируются, указывать только действующие акции из брифа.",
  defaultLanguages: ["lv", "ru"],
  ctas: { lv: "Pieteikt konsultāciju", ru: "Записаться на консультацию", en: "Book a consultation" },
  hashtags: ["#homestoryriga", "#aizkari", "#шторы", "#interjers", "#riga"],
  postingSlots: [
    { weekday: 2, time: "18:00", format: "post" },
    { weekday: 3, time: "09:00", format: "story" },
    { weekday: 4, time: "18:00", format: "carousel" },
    { weekday: 6, time: "11:00", format: "reel" },
  ],
};
