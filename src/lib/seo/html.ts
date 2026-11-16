/**
 * Маленький терпимый разбор HTML для SEO-аудита (без зависимостей, без выполнения JS, линейный по размеру).
 * Нужны теги с атрибутами, видимый текст, содержимое `<title>` и блоков JSON-LD. Это не браузер: поломанная разметка
 * разбирается «как получится», а не «как в Chrome»; для аудита этого достаточно.
 */
export type El = { tag: string; attrs: Record<string, string> };
export type Parsed = { els: El[]; scripts: { type: string; text: string }[]; title: string | null; bodyText: string; htmlLang: string | null };

const RAW = new Set(["script", "style", "textarea", "title"]);
const SKIP_TEXT = new Set(["script", "style", "noscript", "template", "svg", "head"]);
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const TAG = /<(\/?)([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
const ATTR = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (_, e: string) => {
    const k = e.toLowerCase();
    if (k === "amp") return "&"; if (k === "lt") return "<"; if (k === "gt") return ">"; if (k === "quot") return '"'; if (k === "apos") return "'"; if (k === "nbsp") return " ";
    const n = k.startsWith("#x") ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
    return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : "";
  });
}

function attrsOf(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  ATTR.lastIndex = 0;
  let m: RegExpExecArray | null;
  let guard = 0;
  while ((m = ATTR.exec(raw)) && guard++ < 80) {
    const k = m[1].toLowerCase();
    if (!(k in out)) out[k] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
  }
  return out;
}

export function parseHtml(input: string): Parsed {
  const html = input.replace(/<!--[\s\S]*?-->/g, " ");
  const els: El[] = [];
  const scripts: Parsed["scripts"] = [];
  let title: string | null = null;
  let htmlLang: string | null = null;
  const text: string[] = [];
  let skip = 0, inBody = false, sawBody = false, last = 0;
  TAG.lastIndex = 0;
  let m: RegExpExecArray | null;
  const stack: string[] = [];
  while ((m = TAG.exec(html))) {
    const between = html.slice(last, m.index);
    if (between && !skip && (inBody || !sawBody)) text.push(between);
    last = TAG.lastIndex;
    const closing = m[1] === "/", tag = m[2].toLowerCase();
    if (closing) {
      if (SKIP_TEXT.has(tag) && skip > 0 && stack.lastIndexOf(tag) >= 0) { while (stack.length) { const t = stack.pop()!; if (SKIP_TEXT.has(t)) skip--; if (t === tag) break; } }
      if (tag === "body") inBody = false;
      continue;
    }
    const attrs = attrsOf(m[3]);
    els.push({ tag, attrs });
    if (tag === "html") htmlLang = attrs.lang?.trim().slice(0, 35) || null;
    if (tag === "body") { inBody = true; sawBody = true; skip = 0; stack.length = 0; }
    if (RAW.has(tag)) {
      const close = html.toLowerCase().indexOf(`</${tag}`, TAG.lastIndex);
      const end = close < 0 ? html.length : close;
      const content = html.slice(TAG.lastIndex, end);
      if (tag === "title" && title === null) title = decodeEntities(content).replace(/\s+/g, " ").trim().slice(0, 500);
      if (tag === "script") scripts.push({ type: (attrs.type ?? "").split(";", 1)[0].trim().toLowerCase(), text: content.slice(0, 200_000) });
      const gt = html.indexOf(">", end);
      TAG.lastIndex = close < 0 ? html.length : gt < 0 ? html.length : gt + 1;
      last = TAG.lastIndex;
      continue;
    }
    if (!VOID.has(tag) && !m[3].trimEnd().endsWith("/")) {
      if (SKIP_TEXT.has(tag)) { skip++; stack.push(tag); }
    }
  }
  if (last < html.length && !skip) text.push(html.slice(last));
  const bodyText = decodeEntities(text.join(" ")).replace(/\s+/g, " ").trim();
  return { els, scripts, title, bodyText, htmlLang };
}

export const wordCount = (s: string) => (s.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;
