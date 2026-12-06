/**
 * Polar ethics and health claims — ONE module for every text path (experts 06.12, П-1): plan ideas, Threads week, the analyst's
 * Facebook / Threads drafts, post captions (ai/legacy.ts), carousels (gp-checks.ts / carousel/checks.ts) and montage plaques
 * (montage/claude/plan.ts). Owner's rule: Polar never promises or hints at an effect on body or mind; HomeStory never promises
 * «любое пятно» / «вечная чистота». Pure: no imports, safe on client and server.
 */

/**
 * Health / body effects for Polar (RU / LV / EN). «Восстановление» alone is the brand's word (Recovery Club): only «восстановление
 * организма / мышц / после тренировки» and «ускоряет восстановление» are blocked. «Ритуал», «после сеанса тихо и тепло» pass.
 */
export const POLAR_HEALTH = /(?:иммунитет|похуд|жиросжиг|сжига\p{L}*\s+(?:жир|калори)|детокс|токсин|шлак|воспален|стресс\p{L}*\s+(?:снима|уходит|сниж)|снима\p{L}*\s+(?:стресс|напряжен|боль)|от\s+депресс|антидепресс|тревож\p{L}*\s+(?:сниж|уходит)|бессонниц|улучш\p{L}*\s+сон|поможет\s+(?:уснуть|расслаб)|боль\p{L}*\s+в\s|сустав|(?:артериальн|кровян)\p{L}*\s+давлени|давлени\p{L}*\s+(?:крови|норм|сниж|повыш)|сердечн|сердц\p{L}*\s+(?:работ|укрепл|сосуд)|метаболизм|гормон|кортизол|дофамин|эндорфин|норадреналин|закалива\p{L}*|закалк|реабилитац|терапи|профилактик|лечени|лечебн|оздоров|омолож|укрепля\p{L}*\s+(?:здоровь|организм|иммунитет)|(?:ускор\p{L}*|быстр\p{L}*)\s+восстановлени|восстановлени\p{L}*\s+(?:организм|мышц|после\s+тренировк)|польз\p{L}*\s+для\s+здоровь|болезн|заболеван|imunitāt|notievē|tievēšan|detoks|toksīn|iekaisum|stresu\s+mazina|mazina\s+stresu|nomierina\s+nervu|sāpes|locītav|asinsspiedien|sirds\s+darb|vielmaiņ|hormon|kortizol|dopamīn|endorfīn|rūdīšan|rehabilitāc|terapij|profilakse|atveseļ|veselīb\p{L}*\s+uzlab|ārstēšan|ārstniecisk|slimīb|atjauno\p{L}*\s+(?:organism|muskuļ)|immunity|weight\s*loss|detox|cortisol|dopamine|boosts?\s+(?:your\s+)?(?:mood|metabolism))/iu;

/** HomeStory: no «любое пятно», no «вечная чистота», no guaranteed removal. */
export const HOMESTORY_PROMISE = /(?:любо\p{L}*\s+пятн|вс[её]\s+пятна|вечн\p{L}*\s+чистот|навсегда\s+чист|гарантир\p{L}*\s+выведени|jebkur\p{L}*\s+traip|mūžīg\p{L}*\s+tīrīb)/iu;

/** Pressure for Polar (challenge, shaming, countdowns): the brand never pushes (ethics §2). */
export const POLAR_PRESSURE = /(?:слабо\s*\?|пересиль\s+себя|кто\s+не\s+рискует|осталось\s+\d+\s+мест|если\s+ты\s+вс[её]\s+ещ[её]\s+не|рекорд\p{L}*\s+(?:времен|минут)|vājāk\s*\?|palikušas\s+\d+\s+vietas)/iu;

/** The matched fragment of a forbidden claim of the business, or null. */
export function claimHit(business: string | null | undefined, text: string): string | null {
  if (!text) return null;
  const re = business === "polar" ? [POLAR_HEALTH, POLAR_PRESSURE] : business === "homestory" ? [HOMESTORY_PROMISE] : [];
  for (const r of re) { const m = r.exec(text); if (m) return m[0]; }
  return null;
}

/** First hit over several texts (title, hook, caption, slides…). */
export function claimHitIn(business: string | null | undefined, texts: (string | null | undefined)[]): string | null {
  for (const t of texts) { const h = claimHit(business, t ?? ""); if (h) return h; }
  return null;
}

/** Brand stems («a; b; c» or one per line) found in the text. Sentences longer than 40 chars are split at «.» / «—» too. */
export function forbiddenStemHit(forbiddenClaims: string | null | undefined, text: string): string | null {
  const low = text.toLowerCase();
  for (const part of (forbiddenClaims ?? "").split(/[\n;]+/)) {
    const pieces = part.trim().length > 40 ? part.split(/[.—]+/) : [part];
    for (const p of pieces) { const s = p.trim().toLowerCase(); if (s.length >= 4 && low.includes(s)) return s; }
  }
  return null;
}

/**
 * Ethics block for prompts (idea generator, Threads week, analyst, post writer, carousel composer, montage plaques). The AI gateway refuses
 * any prompt with a special-category word (ai/classes.ts SPECIAL_WORDS: «давлени[ея]», «беременн», «болезн», «сердц»…), so this text names
 * the forbidden topics without those words — `tests/health-claims.test.ts` checks it.
 */
export const POLAR_ETHICS = [
  "ЭТИКА POLAR (жёстко, 18+):",
  "1) Не обещаем и не намекаем на эффект для тела и психики: здоровье, сон, стресс, вес, иммунитет, боль, гормоны (кортизол, дофамин, эндорфины), «закаливание», «детокс», «терапия», «профилактика», «восстановление организма или мышц». Говорим о том, что ВИДНО и ЧУВСТВУЕТСЯ в клубе: температура, пар, тишина, дыхание, ритуал, команда, правила безопасности. Субъективное только как «по ощущениям», «гости описывают как…», без причины в теле.",
  "2) Не давим на человека: никаких «слабо?», «пересиль себя», «кто не рискует», вызовов и рекордов времени, счётчиков «осталось N мест», стыжения («если ты всё ещё не…»), страха упустить, сравнения тел и «до/после» тела. Решение за человеком: «если интересно», «когда будешь готов(а)».",
  "3) Безопасность видна: первый раз — коротко и с тренером; слушай своё тело; при любых сомнениях о самочувствии — сначала к врачу. В кадре нет погружения с головой, долгих выдержек, алкоголя рядом с купелью и сауной, детей.",
  "4) Отзывы: только дословно, с согласия автора, про ощущения и атмосферу («было тихо, тепло, не страшно»); «помогло от …» — никогда. История «клиента» не придумывается: нет согласия и факта — нет истории.",
].join("\n");

/** HomeStory counterpart (short): what the texts never promise. */
export const HOMESTORY_ETHICS = "ЭТИКА HOMESTORY: не обещаем вывести любое пятно и «вечную» чистоту; цены, сроки и скидки — только из фактов; клиента не называем; страх («неприятный сюрприз при замере») — без запугивания.";

export const ethicsFor = (business: string | null | undefined): string => (business === "polar" ? POLAR_ETHICS : business === "homestory" ? HOMESTORY_ETHICS : "");

/** Emotions an idea may aim at: Polar never anxiety or anger (pressure). */
export const POLAR_EMOTIONS = ["awe", "joy", "pride", "curiosity"] as const;
export const emotionAllowed = (business: string | null | undefined, emotion: string | null | undefined) =>
  !emotion || business !== "polar" || (POLAR_EMOTIONS as readonly string[]).includes(emotion);
