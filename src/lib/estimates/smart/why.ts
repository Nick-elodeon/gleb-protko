/** Short explanations of every suggested number («why»), Russian templates in why.ru.json (`{name}` placeholders). */
import RU from "./why.ru.json";

const T = RU as Record<string, string>;
export function why(key: string, p: Record<string, string | number> = {}): string {
  const tpl = T[key] ?? key;
  return tpl.replace(/\{(\w+)\}/g, (m, k: string) => (k in p ? String(p[k]) : m));
}
