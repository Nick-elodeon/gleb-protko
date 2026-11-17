/**
 * A small, strict XML reader for ISO 20022 statements (no dependencies). Namespaces are dropped (local names only).
 * Safe by construction: DOCTYPE with entity declarations is refused (no XXE / billion laughs), only the five predefined
 * and numeric entities are expanded, depth and node count are bounded.
 */
import { UserError } from "../crm/errors";

export type XNode = { name: string; attrs: Record<string, string>; children: XNode[]; text: string };

const MAX_DEPTH = 40;
const MAX_NODES = 400_000;
const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function unescape(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, e: string) => {
    if (e[0] === "#") {
      const cp = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    }
    return ENT[e] ?? m;
  });
}

const local = (n: string) => n.slice(n.indexOf(":") + 1);

export function parseXml(src: string): XNode {
  if (/<!ENTITY/i.test(src)) throw new UserError("В XML-файле есть объявления сущностей (ENTITY): такой файл не принимается из соображений безопасности.", 422);
  const root: XNode = { name: "#root", attrs: {}, children: [], text: "" };
  const stack: XNode[] = [root];
  let i = 0, nodes = 0;
  const n = src.length;
  const bad = (why: string): never => { throw new UserError(`Файл не разобран как XML: ${why}. Скачайте выписку заново в формате camt.053.`, 422); };
  while (i < n) {
    const lt = src.indexOf("<", i);
    const top = stack[stack.length - 1];
    if (lt < 0) { top.text += unescape(src.slice(i)); break; }
    if (lt > i) top.text += unescape(src.slice(i, lt));
    if (src.startsWith("<!--", lt)) { const e = src.indexOf("-->", lt + 4); if (e < 0) bad("не закрыт комментарий"); i = e + 3; continue; }
    if (src.startsWith("<![CDATA[", lt)) { const e = src.indexOf("]]>", lt + 9); if (e < 0) bad("не закрыт CDATA"); top.text += src.slice(lt + 9, e); i = e + 3; continue; }
    if (src.startsWith("<?", lt)) { const e = src.indexOf("?>", lt + 2); if (e < 0) bad("не закрыта инструкция"); i = e + 2; continue; }
    if (src.startsWith("<!", lt)) { // DOCTYPE without entities: skip (an internal subset in [...] is skipped as well)
      let depth = 0, j = lt + 2;
      for (; j < n; j++) { const c = src[j]; if (c === "[") depth++; else if (c === "]") depth--; else if (c === ">" && depth <= 0) break; }
      if (j >= n) bad("не закрыт DOCTYPE");
      i = j + 1; continue;
    }
    if (src[lt + 1] === "/") {
      const e = src.indexOf(">", lt + 2); if (e < 0) bad("не закрыт тег");
      const name = local(src.slice(lt + 2, e).trim());
      const cur = stack.pop()!;
      if (stack.length === 0 || cur.name !== name) bad(`закрывающий тег </${name}> не совпадает с <${cur.name}>`);
      i = e + 1; continue;
    }
    // start tag: find the closing '>' outside of quotes
    let j = lt + 1, q = "";
    for (; j < n; j++) { const c = src[j]; if (q) { if (c === q) q = ""; } else if (c === '"' || c === "'") q = c; else if (c === ">") break; }
    if (j >= n) bad("не закрыт тег");
    let inner = src.slice(lt + 1, j);
    const selfClose = inner.endsWith("/");
    if (selfClose) inner = inner.slice(0, -1);
    const m = /^([^\s/>]+)([\s\S]*)$/.exec(inner);
    if (!m) bad("пустой тег");
    const attrs: Record<string, string> = {};
    for (const a of m![2].matchAll(/([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) attrs[local(a[1])] = unescape(a[3] ?? a[4] ?? "");
    const node: XNode = { name: local(m![1]), attrs, children: [], text: "" };
    if (++nodes > MAX_NODES) throw new UserError("XML-файл слишком сложный (слишком много элементов).", 422);
    top.children.push(node);
    if (!selfClose) { stack.push(node); if (stack.length > MAX_DEPTH) throw new UserError("XML-файл слишком глубоко вложен.", 422); }
    i = j + 1;
  }
  if (stack.length !== 1) bad("файл оборван: есть незакрытые теги");
  const el = root.children[0];
  if (!el || root.children.length !== 1) bad("нет корневого элемента");
  return el;
}

/** First descendant by a path of local names, e.g. `at(n, "Acct", "Id", "IBAN")` (direct children at every step). */
export function at(n: XNode | undefined, ...path: string[]): XNode | undefined {
  let cur = n;
  for (const p of path) { cur = cur?.children.find((c) => c.name === p); if (!cur) return undefined; }
  return cur;
}
export const all = (n: XNode | undefined, name: string): XNode[] => n?.children.filter((c) => c.name === name) ?? [];
export const txt = (n: XNode | undefined, ...path: string[]): string => at(n, ...path)?.text.trim() ?? "";
/** Every descendant element with the given local name. */
export function deep(n: XNode, name: string, out: XNode[] = []): XNode[] {
  for (const c of n.children) { if (c.name === name) out.push(c); deep(c, name, out); }
  return out;
}
