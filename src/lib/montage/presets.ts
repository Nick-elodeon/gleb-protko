/**
 * Готовые задания для автомонтажа: человек выбирает стиль ролика одной кнопкой, текст можно дописать.
 * Цвета, шрифты и логотип всегда берутся из бренд-кита — пресет задаёт только сюжет, темп и характер анимаций.
 */
export type MontagePreset = { id: string; label: string; request: string };

export const MONTAGE_PRESETS: MontagePreset[] = [
  {
    // SA's default request (components/montage/claude-montage.tsx defaultRequest), word for word: the default here too (parity 07.12)
    id: "brand",
    label: "Стиль бренда",
    request: "Смонтируй это видео в стиле бренда: современная, динамичная моушн-графика, вставки по смыслу речи.",
  },
  {
    id: "review",
    label: "Обзор объекта",
    request: "Обзор объекта: крючок-заголовок в первые 2 с, дальше общий план → детали → итог. Плашки с 2–3 ключевыми фактами, в конце итог и призыв написать нам. Темп средний, анимации плавные.",
  },
  {
    id: "before-after",
    label: "До / после",
    request: "Формат «до и после»: в начале крупно проблема («было»), потом результат («стало»). Плашки «ДО» и «ПОСЛЕ» с контрастной сменой, одна цифра или факт о результате, в конце призыв записаться.",
  },
  {
    id: "promo",
    label: "Динамичное промо",
    request: "Короткое динамичное промо: быстрые склейки, без пауз, крупные слова на весь экран в ритм речи, 1–2 счётчика или цифры, резкие появления. В конце предложение и призыв.",
  },
  {
    id: "expert",
    label: "Совет эксперта",
    request: "Спокойный экспертный ролик: заголовок-вопрос в начале, нумерованные плашки с советами (1, 2, 3) по ходу речи, сдержанные анимации без мельтешения, в конце вывод.",
  },
  {
    id: "testimonial",
    label: "Отзыв клиента",
    request: "Отзыв: в начале цитата-крючок из речи крупно в кавычках, по ходу 1–2 короткие цитаты на плашках, минимум графики, тёплый спокойный темп, в конце «Спасибо за доверие».",
  },
  {
    id: "minimal",
    label: "Минимализм",
    request: "Минималистичный монтаж: только склейки без длинных пауз, титры и одна короткая плашка-заголовок в начале. Без логотипа и карточек в конце. Никаких счётчиков и полноэкранных вставок.",
  },
];

/**
 * Owner 09.12: the person's own text and the style are ADDED to each other, never one replacing the other. The text box holds only
 * what the person wrote; the style is a separate pick; the montage gets both (the person's words first — they win on conflicts).
 */
export function composeMontageRequest(brief: string, styleId: string | null): string {
  const style = MONTAGE_PRESETS.find((p) => p.id === styleId) ?? null;
  const own = brief.trim();
  if (!style) return own;
  return own ? `${own}\n\n${STYLE_MARKER} ${style.request}` : style.request;
}

/** The fixed line composeMontageRequest puts between the person's text and the style's text. */
export const STYLE_MARKER = "Стиль монтажа (если не спорит с текстом выше):";

/**
 * The inverse of composeMontageRequest (lead 09.12: the editor showed «Стиль бренда» picked while the stored request carried «Динамичное
 * промо»): a stored request → the person's own text + the style it was composed with. A request that is a preset's text alone → that style
 * with no own text; text + marker + a preset's text → both; anything else (an old free text, a preset text edited by hand) → all of it is
 * own text and no style, so composing it back never adds a second style. compose(split(x)) === x.trim() for every x.
 */
export function splitMontageRequest(request: string): { brief: string; styleId: string | null } {
  const text = request.trim();
  const alone = MONTAGE_PRESETS.find((p) => p.request === text);
  if (alone) return { brief: "", styleId: alone.id };
  const at = text.lastIndexOf(STYLE_MARKER);
  if (at >= 0) {
    const own = text.slice(0, at).trim();
    const style = MONTAGE_PRESETS.find((p) => p.request === text.slice(at + STYLE_MARKER.length).trim());
    if (style && own && composeMontageRequest(own, style.id) === text) return { brief: own, styleId: style.id };
  }
  return { brief: text, styleId: null };
}

/**
 * What «Автомонтаж» shows first: a request the project / link brings (doc.autoMontage.request, `?req=`) wins and is split back into the own
 * text + the style; else what this browser kept for the project (a reload); else an empty text with the default style.
 */
export function initialMontageBrief(initialRequest: string | null | undefined, kept: { brief?: unknown; styleId?: unknown } | null, maxBrief = 1500): { brief: string; styleId: string | null } {
  if (initialRequest?.trim()) { const s = splitMontageRequest(initialRequest); return { brief: s.brief.slice(0, maxBrief), styleId: s.styleId }; }
  const brief = typeof kept?.brief === "string" ? kept.brief.slice(0, maxBrief) : "";
  const k = kept && "styleId" in kept ? kept.styleId : undefined;
  const styleId = k === null ? null : typeof k === "string" && MONTAGE_PRESETS.some((p) => p.id === k) ? k : MONTAGE_PRESETS[0].id;
  return { brief, styleId };
}
