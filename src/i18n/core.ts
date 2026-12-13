/**
 * Ядро i18n (03-spec §9): поиск строки по ключу и подстановка параметров. Без обращений к Node и React: работает и в браузере, и на сервере.
 *
 * Формат строки (подмножество ICU):
 *   `{имя}`                                     — подставить параметр (как `${имя}` в шаблоне: число и строка как есть, `undefined` печатается «undefined»);
 *   `{n, plural, one{…} few{…} many{…} other{…}}` — склонение по правилам языка (`Intl.PluralRules`); внутри веток можно `{n}`;
 *   `\{` и `\}`                                  — сами скобки в тексте.
 * Нет LV-строки — берётся RU (экран не ломается), нет и RU — сам ключ (видно в тесте). Параметр не передан — остаётся `{имя}`.
 */
import { MESSAGES, type Locale } from "./messages";

export type { Locale };
export type Param = string | number | boolean | bigint | Date | null | undefined;
export type Params = Record<string, Param>;

export const LOCALES = ["ru", "lv"] as const;
export const DEFAULT_LOCALE: Locale = "ru";

export function normalizeLocale(v: string | null | undefined): Locale {
  const x = (v ?? "").trim().toLowerCase().slice(0, 2);
  return (LOCALES as readonly string[]).includes(x) ? (x as Locale) : DEFAULT_LOCALE;
}

/** Строка как записана в словаре: LV, иначе RU, иначе `undefined`. */
export function lookup(locale: Locale, key: string): string | undefined {
  return MESSAGES[locale]?.[key] ?? MESSAGES.ru[key];
}

const rules: Partial<Record<Locale, Intl.PluralRules>> = {};
const pluralCategory = (locale: Locale, n: number): string => (rules[locale] ??= new Intl.PluralRules(locale)).select(n);

type Node = string | { name: string } | { name: string; plural: Record<string, Node[]> };

function parse(src: string): Node[] {
  let i = 0;
  const seq = (stop: boolean): Node[] => {
    const out: Node[] = [];
    let buf = "";
    const flush = () => { if (buf) { out.push(buf); buf = ""; } };
    while (i < src.length) {
      const c = src[i];
      if (c === "\\" && (src[i + 1] === "{" || src[i + 1] === "}")) { buf += src[i + 1]; i += 2; continue; }
      if (c === "}" && stop) break;
      if (c === "{") {
        const close = src.indexOf("}", i);
        const comma = src.indexOf(",", i);
        if (comma !== -1 && comma < close) {
          // {name, plural, cat{…} cat{…}}
          const name = src.slice(i + 1, comma).trim();
          const rest = src.indexOf(",", comma + 1);
          const kind = src.slice(comma + 1, rest).trim();
          if (kind !== "plural") { buf += c; i++; continue; }
          i = rest + 1;
          const branches: Record<string, Node[]> = {};
          for (;;) {
            while (/\s/.test(src[i] ?? "")) i++;
            if (src[i] === "}" || i >= src.length) break;
            const open = src.indexOf("{", i);
            const cat = src.slice(i, open).trim();
            i = open + 1;
            branches[cat] = seq(true);
            i++; // закрывающая } ветки
          }
          i++; // закрывающая } всего блока
          flush();
          out.push({ name, plural: branches });
          continue;
        }
        if (close === -1) { buf += c; i++; continue; }
        flush();
        out.push({ name: src.slice(i + 1, close).trim() });
        i = close + 1;
        continue;
      }
      buf += c;
      i++;
    }
    flush();
    return out;
  };
  return seq(false);
}

const cache = new Map<string, Node[]>();

function render(nodes: Node[], locale: Locale, params: Params): string {
  let out = "";
  for (const n of nodes) {
    if (typeof n === "string") { out += n; continue; }
    if (!(n.name in params)) { out += "plural" in n ? "" : `{${n.name}}`; continue; }
    const v = params[n.name];
    if ("plural" in n) {
      const num = Number(v);
      const cat = pluralCategory(locale, num);
      const branch = n.plural[`=${num}`] ?? n.plural[cat] ?? n.plural.other ?? [];
      // ICU: «#» inside a plural branch is the number itself («# неделя» → «1 неделя»)
      out += render(branch, locale, params).replace(/#/g, String(num));
    } else out += String(v);
  }
  return out;
}

/** Подставить параметры в строку уже выбранного языка. */
export function format(message: string, locale: Locale, params: Params = {}): string {
  if (!message.includes("{") && !message.includes("\\")) return message;
  let nodes = cache.get(message);
  if (!nodes) { nodes = parse(message); cache.set(message, nodes); }
  return render(nodes, locale, params);
}

/** Строка по ключу и языку получателя. */
export function tr(locale: Locale, key: string, params?: Params): string {
  const m = lookup(locale, key);
  return m === undefined ? key : format(m, locale, params);
}

/** Склонение «N действие / действия / действий» без ключа в словаре (для редких мест); для экранов — ICU-ветки в самой строке. */
export function plural(locale: Locale, n: number, forms: { ru: [string, string, string]; lv: [string, string] }): string {
  const cat = pluralCategory(locale, n);
  if (locale === "lv") return `${n} ${cat === "one" ? forms.lv[0] : forms.lv[1]}`;
  return `${n} ${cat === "one" ? forms.ru[0] : cat === "few" ? forms.ru[1] : forms.ru[2]}`;
}
