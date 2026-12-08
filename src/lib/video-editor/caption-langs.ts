/**
 * Two languages picked BEFORE «Сделать титры» (owner 08.12: «выбираю язык видео и язык титров — речь распознаётся на своём языке, а
 * титры сразу переводятся»): the language SPOKEN in the video (recognition always runs in it — a Russian HomeStory video recognised as
 * Latvian gave «ka varu» ×100) and the language of the captions (another one = a translation right after the recognition).
 * The pair is remembered per business in this browser (start screen and editor share it). Pure apart from localStorage (guarded).
 */
export type CapLangCode = "lv" | "ru" | "en";
export type LangPair = { speech: CapLangCode; captions: CapLangCode };

export const CAP_LANGS: readonly CapLangCode[] = ["ru", "lv", "en"];
/**
 * `?speechLang=ru&capLang=lv` on the editor address: the pair picked on the start screen. Only a link that carries BOTH starts «Сделать
 * титры» by itself; any other entry (post page, pool card, «Ролик из видео») opens «Титры» with the switches and the button, not running.
 */
export const CAPTION_LANG_PARAM = "capLang";
export const SPEECH_LANG_PARAM = "speechLang";
const KEY = (business: string) => `gp-video-langs:${business}`;

export const isLang = (v: unknown): v is CapLangCode => v === "lv" || v === "ru" || v === "en";

/** The pair to show: the last choice for this business, else the business default for the speech and captions = the speech. */
export function defaultPair(stored: Partial<LangPair> | null | undefined, businessDefault: CapLangCode): LangPair {
  const speech = isLang(stored?.speech) ? stored.speech : businessDefault;
  const captions = isLang(stored?.captions) ? stored.captions : speech;
  return { speech, captions };
}

export function readLangPair(business: string): Partial<LangPair> | null {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(KEY(business));
    if (!raw) return null;
    const j = JSON.parse(raw) as Partial<LangPair>;
    return { ...(isLang(j.speech) ? { speech: j.speech } : {}), ...(isLang(j.captions) ? { captions: j.captions } : {}) };
  } catch { return null; }
}

export function saveLangPair(business: string, pair: LangPair): void {
  try { localStorage.setItem(KEY(business), JSON.stringify(pair)); } catch { /* private mode: the defaults next time */ }
}

/**
 * The pair the editor shows. Speech: the start screen's `?speechLang=`, else the PROJECT's own speech language (never the business's last
 * pick over it — 08.12 review: a remembered pair beat the project and could repeat the wrong-language bug), else the last pick, else RU.
 * Captions: `?capLang=`, else the captions on screen of a project with words, else the last pick when it was made for the same speech
 * language, else the speech language (no translation).
 */
export function editorPair(i: { stored: Partial<LangPair> | null; urlSpeech?: string | null; urlCaptions?: string | null; docSpeech?: CapLangCode; docCaptions?: CapLangCode; hasWords: boolean }): LangPair {
  const speech = (isLang(i.urlSpeech) ? i.urlSpeech : undefined) || i.docSpeech || (isLang(i.stored?.speech) ? i.stored.speech : undefined) || "ru";
  const captions = (isLang(i.urlCaptions) ? i.urlCaptions : undefined) || (i.hasWords ? i.docCaptions ?? i.docSpeech : undefined)
    || (i.stored?.speech === speech && isLang(i.stored?.captions) ? i.stored.captions : undefined) || speech;
  return { speech, captions };
}

/** The editor starts «Сделать титры» by itself only when the link names both languages (picked on the start screen just now). */
export const autoStartsCaptions = (search: string) => {
  const q = new URLSearchParams(search);
  return isLang(q.get(SPEECH_LANG_PARAM)) && isLang(q.get(CAPTION_LANG_PARAM));
};

/** The captions need a translation pass after the recognition. */
export const needsTranslation = (p: LangPair) => p.captions !== p.speech;
