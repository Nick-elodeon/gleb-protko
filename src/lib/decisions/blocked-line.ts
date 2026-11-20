/** Pure: the one line under the feed (acceptance defect 10). */
type Blocked = { id: string; title: string; reason: string; href: string };

/** One line for the owner instead of a list of old drafts (acceptance defect 10): «4 черновика без фото — открыть». */
export function blockedLine(blocked: Blocked[]): { text: string; href: string } | null {
  if (!blocked.length) return null;
  const n = blocked.length;
  const noFiles = blocked.filter((b) => b.reason === "нет файлов").length;
  const word = (k: number, one: string, few: string, many: string) => (k % 10 === 1 && k % 100 !== 11 ? one : k % 10 >= 2 && k % 10 <= 4 && (k % 100 < 12 || k % 100 > 14) ? few : many);
  if (noFiles === n) return { text: `${n} ${word(n, "черновик", "черновика", "черновиков")} без фото`, href: "/content/plan" };
  return { text: `${n} ${word(n, "предложение ждёт", "предложения ждут", "предложений ждут")} доработки`, href: blocked[0].href };
}
