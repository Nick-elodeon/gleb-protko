/**
 * Round 4 (14.12): the rows of «Ждут вас» in plain words. Stored titles carry internal task numbers («T-646 Собрать слайды…») and
 * old technical names; the person sees neither. Pure.
 * Round 6: the same for the stored texts of an approval card (title, summary, preview) — the data-retention card said «Решение
 * требует кода, если включена 2FA», «(отчёт №1)», «72 позиции»; a quote said «КП». Old rows keep their stored words, so they are
 * rewritten on the way to the screen.
 */
const OLD: [RegExp, string | ((...m: string[]) => string)][] = [
  [/Собрать слайды карусели вручную/gu, "Сделать слайды карусели без ИИ"],
  [/Решение (?:требует кода|подтверждается кодом из приложения), если (?:включена 2FA|вход с кодом включён)\.?/gu, "Нужен код подтверждения из приложения."],
  [/\s*\(отч[её]т №\s*\d+\)/gu, ""],
  [/[Оо]тч[её]т №\s*\d+/gu, (m) => (m[0] === "О" ? "Отчёт" : "отчёт")],
  [/(\d+) позици(?:я|и|й)(?![А-Яа-яЁё])/gu, (_m, n) => `${n} ${recordWord(Number(n))}`],
  [/(^|[\s«(])[вВ] КП(?![А-Яа-яЁё])/gu, (_m, p) => `${p}в коммерческом предложении`],
  [/(^|[\s«(])КП(?![А-Яа-яЁё])/gu, (_m, p) => `${p}коммерческое предложение`],
  [/(?<![A-Za-z0-9])2FA(?![A-Za-z0-9])/gu, "код из приложения"],
];
/** «1 запись», «3 записи», «72 записи», «5 записей». */
function recordWord(n: number): string {
  const a = n % 10, b = n % 100;
  if (a === 1 && b !== 11) return "запись";
  if (a >= 2 && a <= 4 && (b < 12 || b > 14)) return "записи";
  return "записей";
}

export function plainTitle(text: string): string {
  let out = text.replace(/(^|[\s:«(])T-\d+\s+/gu, "$1").replace(/\s{2,}/gu, " ");
  for (const [re, to] of OLD) out = out.replace(re, to as string);
  return out;
}

/** An approval's stored texts for the screen: title, summary, preview text and rows (round 6). */
export function plainPreview<T extends Record<string, unknown>>(preview: T): T {
  const out: Record<string, unknown> = { ...preview };
  if (typeof out.text === "string") out.text = plainTitle(out.text);
  if (Array.isArray(out.rows)) out.rows = (out.rows as unknown[]).map((r) => (Array.isArray(r) ? r.map((c) => (typeof c === "string" ? plainTitle(c) : c)) : r));
  return out as T;
}
