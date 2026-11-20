/** Подписи и хэштеги (01-ai-autonomy P6). Лимиты совпадают с инструкцией composer.ts (подпись ≤900, ≤5 хэштегов, ≤2 эмодзи). */
export const thresholds = {
  captionMaxChars: 900,
  firstLineMaxChars: 125,
  hashtagsMax: 5,
  emojiMax: 2,
} as const;
